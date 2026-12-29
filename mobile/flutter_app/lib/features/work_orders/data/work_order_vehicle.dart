import '../../../core/network/api_contracts.dart';
import '../../../core/sync/sync_models.dart';

/// B-CADASTROS F25 — a OS de veículo nasce com placa. O app não tem o cadastro do serviço, então sempre pergunta se é de
/// veículo, sem resposta marcada. O servidor é quem confere a placa.
class WorkOrderVehicleContract {
  const WorkOrderVehicleContract._();

  /// Os campos na fila do aparelho; no envio viram `service_details`.
  static const flagField = 'is_vehicle';
  static const plateField = 'plate';

  static const flagRequired = 'work_order_vehicle_flag_required';
  static const plateRequired = 'plate_required';

  static const question = 'É um serviço de veículo? *';
  static const answerRequired = 'Responda se é um serviço de veículo.';
  static const plateLabel = 'Placa do veículo *';
  static const plateMissing = 'Informe a placa do veículo.';

  /// A frase do conflito, ou `null` quando o conflito não é de veículo.
  static String? conflictMessage(String? code) => switch (code) {
    flagRequired => 'Informe se esta OS é de veículo.',
    plateRequired => 'Informe uma placa válida, como ABC1234 ou ABC1D23.',
    _ => null,
  };
}

/// A criação que o servidor devolveu por causa do veículo: nada foi gravado lá, e a saída é a pessoa responder.
bool isVehicleChoiceConflict(SyncAction action) =>
    action.status == SyncStatus.conflict &&
    action.type == WorkOrderSyncActionTypes.create &&
    WorkOrderVehicleContract.conflictMessage(action.lastErrorCode) != null;
