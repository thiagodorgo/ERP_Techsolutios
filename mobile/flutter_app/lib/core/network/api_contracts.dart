class ExpenseApiEndpoints {
  const ExpenseApiEndpoints._();

  static const expensePolicies = '/api/v1/expense-policies';
  static const expenseCategories = '/api/v1/expense-categories';
  static const expenseReports = '/api/v1/expense-reports';
  static const mobileBootstrap = '/api/v1/mobile/bootstrap';
  static const mobileExpenseSync = '/api/v1/mobile/sync/expense-actions';

  static String expenseReport(String reportId) {
    return '/api/v1/expense-reports/$reportId';
  }

  static String expenseReportItems(String reportId) {
    return '/api/v1/expense-reports/$reportId/items';
  }

  static String submitExpenseReport(String reportId) {
    return '/api/v1/expense-reports/$reportId/submit';
  }

  // B-RDV-COMPROVANTE — upload multipart do comprovante (1 arquivo por requisicao).
  static String receiptUpload(String reportId, String itemId) =>
      '/api/v1/expense-reports/$reportId/items/$itemId/receipt';
}

class WorkOrderApiEndpoints {
  const WorkOrderApiEndpoints._();

  static const workOrders = '/api/v1/work-orders';
  static const fieldVehicleResolveQr = '$workOrders/field-vehicle/resolve-qr';
  static const mobileFieldAssignments = '/api/v1/mobile/field-assignments';
  static const mobileWorkOrderSync = '/api/v1/mobile/sync/work-order-actions';

  // D1 (seleção viatura/equipe): listas de cadastro para os seletores.
  static const vehicles = '/api/v1/vehicles';
  static const teams = '/api/v1/teams';

  // Os pátios em que a pessoa pode abrir OS.
  static const yardOptions = '/api/v1/work-orders/options/yards';

  static String workOrder(String id) => '/api/v1/work-orders/$id';
  static String workOrderStatus(String id) => '/api/v1/work-orders/$id/status';
  static String workOrderTimeline(String id) =>
      '/api/v1/work-orders/$id/timeline';
  static String workOrderAssign(String id) => '/api/v1/work-orders/$id/assign';
  static String authorityRemovalPhotos(String id) =>
      '/api/v1/work-orders/$id/authority-removal-photos';
  static String workOrderEvidence(String id) =>
      '/api/v1/work-orders/$id/evidence';
  static String workOrderApprovalRequests(String id) =>
      '/api/v1/work-orders/$id/approval-requests';
  static String mobileFieldAssignment(String assignmentId) =>
      '/api/v1/mobile/field-assignments/$assignmentId/status';
  static String mobileWorkOrderEvidence(String workOrderId) =>
      '/api/v1/mobile/work-orders/$workOrderId/evidence';
}

class WorkOrderSyncActionTypes {
  const WorkOrderSyncActionTypes._();

  static const statusUpdate = 'work_order.status_update';
  static const create = 'work_order.create';
  static const approvalRequest = 'work_order.approval_request';
  static const evidenceAttach = 'work_order.evidence_attach';
  static const unableToStart = 'work_order.unable_to_start';

  // B-APP-PONTA-A-PONTA FP-3: "Cheguei no pátio". É registro na linha do tempo; a
  // situação da OS não muda.
  static const yardArrival = 'work_order.yard_arrival';

  // D1 (seleção viatura/equipe): carrega vehicle_id/team_id opcionais + o
  // operator_id atual da OS (obrigatório no backend).
  static const assign = 'work_order.assign';

  // B-LEG-M10-03b (R4): pré-entrada do guincheiro (conclusão de OS de guincho
  // coleta os dados do veículo/motorista/dono e envia junto com a conclusão).
  static const towIntake = 'work_order.tow_complete_with_intake';
}

// B-LEG-M10-03b (R4, §4.1) — versão do payload da pré-entrada; o servidor só
// aceita `tow_intake_v1` (parseTowIntakeV1). Vive FORA de `*SyncActionTypes`
// de propósito: as guardas F24 (B-SAN3-13) e R1 (B-SAN3-16) leem toda
// `static const … = '…'` de classe `*SyncActionTypes` como TIPO DE AÇÃO, e a
// versão do payload não é um tipo de ação.
class TowIntakeContract {
  const TowIntakeContract._();

  static const version = 'tow_intake_v1';
}

class ExpenseSyncActionTypes {
  const ExpenseSyncActionTypes._();

  static const reportCreate = 'expense_report.create';
  static const itemCreate = 'expense_item.create';
  static const reportSubmit = 'expense_report.submit';
  static const receiptAttach = 'expense_receipt.attach';

  static const supported = {
    reportCreate,
    itemCreate,
    reportSubmit,
    receiptAttach,
  };

  // Tipos que o backend atende. Os 3 primeiros viajam no LOTE
  // (/mobile/sync/expense-actions); o comprovante (B-RDV-COMPROVANTE) tem rota
  // multipart propria e NUNCA entra no lote — o replay de lote o deixa pendente
  // para o expense_receipt_sync quando este conjunto o contem.
  static const backendSupported = {
    reportCreate,
    itemCreate,
    reportSubmit,
    receiptAttach,
  };
}

/// B-FECHA-VISTORIA-FOTOS — a vistoria de recepção e as fotos por posição.
class YardEntryPhotoApiEndpoints {
  const YardEntryPhotoApiEndpoints._();

  static String inspection(String processId) =>
      '/api/v1/impound-processes/${Uri.encodeComponent(processId)}/inspection';
  static String photos(String processId) => '${inspection(processId)}/photos';
}

class YardQrLabelApiEndpoints {
  const YardQrLabelApiEndpoints._();

  static String issue(String processId) =>
      '/api/v1/impound-processes/${Uri.encodeComponent(processId)}/qr-label';
}

class ChecklistApiEndpoints {
  const ChecklistApiEndpoints._();

  static const available = '/api/v1/mobile/checklists/available';
  static const mobileChecklistSync = '/api/v1/mobile/sync/checklist-actions';

  static String checklistRender(String checklistId) =>
      '/api/v1/mobile/checklists/$checklistId/render';
  static String runs() => '/api/v1/mobile/checklist-runs';
  static String run(String runId) => '/api/v1/mobile/checklist-runs/$runId';
  static String completeRun(String runId) =>
      '/api/v1/mobile/checklist-runs/$runId/complete';
  static String markers(String runId) =>
      '/api/v1/mobile/checklist-runs/$runId/markers';
  static String divergence(String runId) =>
      '/api/v1/mobile/checklist-runs/$runId/divergence';
  static String acknowledgement(String runId) =>
      '/api/v1/mobile/checklist-runs/$runId/acknowledgement';
  static String attachments(String runId) =>
      '/api/v1/mobile/checklist-runs/$runId/attachments';
  static String downloadAttachment(String runId, String attachmentId) =>
      '/api/v1/mobile/checklist-runs/$runId/attachments/$attachmentId/download';
  static String comparison(String runId) =>
      '/api/v1/mobile/checklist-runs/$runId/comparison';
}

class ChecklistSyncActionTypes {
  const ChecklistSyncActionTypes._();

  static const runCreate = 'checklist_run.create';
  static const answerUpsert = 'checklist_answer.upsert';
  static const runComplete = 'checklist_run.complete';
  static const markerCreate = 'checklist_marker.create';
  static const divergenceCreate = 'checklist_divergence.create';
  static const acknowledgementCreate = 'checklist_acknowledgement.create';
  static const attachmentAttach = 'checklist_attachment.attach';
}

class EntryChargeApiEndpoints {
  const EntryChargeApiEndpoints._();

  static String composition(String processId) =>
      '/api/v1/impound-processes/$processId/entry-charges';

  static String options(String processId) =>
      '/api/v1/impound-processes/$processId/entry-charge-options';
}

class EntryChargeSyncActionTypes {
  const EntryChargeSyncActionTypes._();

  static const compositionCreate = 'entry_charge.composition_create';
}

class InventoryApiEndpoints {
  const InventoryApiEndpoints._();

  static const sync = '/api/v1/mobile/sync/inventory-actions';
  static const technicianStock = '/api/v1/mobile/technician/stock';
}

class InventorySyncActionTypes {
  const InventorySyncActionTypes._();

  // B-O6R-04b: legado. Os dois tipos abaixo não são mais produzidos pelo app (as telas Nova Entrada e Nova Saída
  // saíram, e o servidor os recusa). Ficam só para reconhecer e encerrar uma ação antiga que já estava na fila.
  static const entryCreate = 'inventory_entry.create';
  static const exitCreate = 'inventory_exit.create';
  static const materialAdd = 'work_order_material.add';
  static const materialRemove = 'work_order_material.remove';
}

// B-APP-ACEITE-DESPACHO — o técnico responde ao despacho dele (aceitar ou recusar com motivo), offline-first.
// Contrato `mobile_dispatch_actions_sync@2026-12-18.b-app-aceite-despacho`. A lista e o detalhe do despacho são os
// da Operação de Campo, que o servidor já restringe ao próprio técnico.
class FieldDispatchApiEndpoints {
  const FieldDispatchApiEndpoints._();

  static const dispatches = '/api/v1/operations/dispatches';
  static const sync = '/api/v1/mobile/sync/dispatch-actions';

  static String dispatch(String id) => '/api/v1/operations/dispatches/$id';
}

class FieldDispatchSyncActionTypes {
  const FieldDispatchSyncActionTypes._();

  static const decision = 'field_dispatch_decision';
}

class EvidenceApiEndpoints {
  const EvidenceApiEndpoints._();

  static const sync = '/api/v1/mobile/sync/evidence-actions';
  static const upload = '/api/v1/mobile/evidence-uploads';
}

class FieldLocationApiEndpoints {
  const FieldLocationApiEndpoints._();

  static const mobileFieldLocations = '/api/v1/mobile/field-locations';

  // B-SAN3-17 — o técnico registra (aceite, com `field_location:send`) e revoga
  // (só com a sessão) o PRÓPRIO consentimento de localização. Contrato
  // `mobile_location_consent@2026-11.b-san3-17`.
  static const mobileLocationConsent = '/api/v1/mobile/location-consent';
  static const mobileLocationConsentRevoke =
      '/api/v1/mobile/location-consent/revoke';
}

class TelemetryApiEndpoints {
  const TelemetryApiEndpoints._();

  // Ω4C PR-13 — ingestão em lote de telemetria (heartbeat GPS consent-gated +
  // acessos + recusas). Produtor do que o backend PR-12 ingere.
  static const mobileTelemetry = '/api/v1/mobile/telemetry';
}

class EvidenceSyncActionTypes {
  const EvidenceSyncActionTypes._();

  static const workOrderPhoto = 'evidence.work_order_photo';
  static const workOrderSignature = 'evidence.work_order_signature';
  static const workOrderObservation = 'evidence.work_order_observation';
  static const fieldPhoto = 'evidence.field_photo';
  static const fieldSignature = 'evidence.field_signature';
  static const fieldObservation = 'evidence.field_observation';

  static const supported = {
    workOrderPhoto,
    workOrderSignature,
    workOrderObservation,
    fieldPhoto,
    fieldSignature,
    fieldObservation,
  };
}

class ExpenseBackendStatuses {
  const ExpenseBackendStatuses._();

  static const draft = 'draft';
  static const syncPending = 'sync_pending';
  static const readyToSubmit = 'ready_to_submit';
  static const submitted = 'submitted';
  static const underReview = 'under_review';
  static const returned = 'returned';
  static const approvedManager = 'approved_manager';
  static const approvedFinance = 'approved_finance';
  static const rejected = 'rejected';
  static const scheduledForPayment = 'scheduled_for_payment';
  static const paid = 'paid';
  static const cancelled = 'cancelled';
}
