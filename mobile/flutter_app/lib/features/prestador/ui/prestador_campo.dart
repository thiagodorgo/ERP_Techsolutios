import '../../../core/sync/sync_models.dart';
import '../../../shared/ui/campo_kit.dart';
import '../../campo/ui/materiais_usados_tela.dart';
import '../../campo/ui/prestador_telas.dart';
import '../../work_orders/domain/work_order_models.dart';
import '../domain/prestador_models.dart';

/// d14mbp — Conversores e situação de tela do fluxo do prestador, sem reescrever
/// nada da escrita (o repositório continua sendo a única porta de gravação).

MaterialEnvio materialEnvioOf(SyncStatus s) => switch (s) {
  SyncStatus.synced => MaterialEnvio.sincronizado,
  SyncStatus.local => MaterialEnvio.noAparelho,
  SyncStatus.pending || SyncStatus.syncing => MaterialEnvio.pendente,
  SyncStatus.failed => MaterialEnvio.falha,
  SyncStatus.conflict => MaterialEnvio.conflito,
};

/// Situação da tela a partir dos materiais da OS (a mesma semântica do cartão):
/// conflito/falha → falha; pendente/no aparelho → fila; offline vence.
CampoSituacao materiaisSituacao(
  Iterable<WorkOrderMaterial> materiais, {
  required bool offline,
}) {
  if (offline) return CampoSituacao.offline;
  var temPendente = false;
  for (final m in materiais) {
    if (m.syncStatus == SyncStatus.conflict ||
        m.syncStatus == SyncStatus.failed) {
      return CampoSituacao.falha;
    }
    if (m.syncStatus == SyncStatus.pending ||
        m.syncStatus == SyncStatus.syncing ||
        m.syncStatus == SyncStatus.local) {
      temPendente = true;
    }
  }
  if (temPendente) return CampoSituacao.fila;
  return CampoSituacao.normal;
}

MaterialPrestador materialPrestadorOf(WorkOrderMaterial m) => MaterialPrestador(
  nome: m.name,
  codigo: m.sku,
  quantidade: '${m.quantity} ${m.unit}',
);

MaterialUsado materialUsadoOf(WorkOrderMaterial m) => MaterialUsado(
  nome: m.name,
  codigo: m.sku,
  quantidade: m.quantity,
  unidade: m.unit,
  envio: materialEnvioOf(m.syncStatus),
);

/// O equipamento do cliente é o veículo atendido quando existe; não há cadastro
/// de equipamento ligado à OS (pendência declarada em prestador_telas.dart).
EquipamentoCliente equipamentoDoPrestador(WorkOrder wo) => EquipamentoCliente(
  nome: wo.attendedVehicleModel ?? wo.title,
  linha: 'Equipamento do cliente',
  placa: wo.attendedVehiclePlateForDisplay,
);

/// O defeito relatado é o título da OS (não há campo próprio no modelo).
String defeitoDoPrestador(WorkOrder wo) => wo.title;
