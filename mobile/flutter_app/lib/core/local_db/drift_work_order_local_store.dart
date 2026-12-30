import 'package:drift/drift.dart';

import '../../features/work_orders/data/work_order_local_store.dart';
import '../../features/work_orders/domain/work_order_models.dart';
import '../../core/sync/sync_models.dart';
import 'app_database.dart';

class DriftWorkOrderLocalStore implements WorkOrderLocalStore {
  DriftWorkOrderLocalStore(this._db);

  final AppDatabase _db;

  // ---------------------------------------------------------------------------
  // Work Orders
  // ---------------------------------------------------------------------------

  @override
  Future<List<WorkOrder>> loadWorkOrders() async {
    final rows = await _db
        .customSelect('SELECT * FROM work_orders ORDER BY created_at DESC')
        .get();
    return rows.map(_workOrderFromRow).toList();
  }

  @override
  Future<void> saveWorkOrder(WorkOrder order) async {
    await _db.customInsert(
      'INSERT OR REPLACE INTO work_orders '
      '(local_id, server_id, tenant_id, code, title, customer_name, '
      'customer_document, customer_phone, '
      'service_address, latitude, longitude, status, priority, '
      'assigned_user_id, scheduled_at, started_at, arrived_at, '
      'completed_at, checklist_id, sync_status, created_at, updated_at, '
      'service_type, vehicle_id, vehicle_plate, team_id, team_name, '
      'checkin_mode, checkin_plate_tail, '
      'destination_address, destination_latitude, destination_longitude, '
      'attended_vehicle_plate_masked, attended_vehicle_model, '
      'attended_vehicle_color, sla_due_at) '
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'
      '?,?,?,?,?,?,?)',
      variables: [
        Variable<String>(order.localId),
        Variable<String>(order.serverId),
        Variable<String>(order.tenantId),
        Variable<String>(order.code),
        Variable<String>(order.title),
        Variable<String>(order.customerName),
        Variable<String>(order.customerDocument),
        Variable<String>(order.customerPhone),
        Variable<String>(order.serviceAddress),
        Variable<double>(order.latitude),
        Variable<double>(order.longitude),
        Variable<String>(order.status.name),
        Variable<String>(order.priority.name),
        Variable<String>(order.assignedUserId),
        Variable<int>(_msOrNull(order.scheduledAt)),
        Variable<int>(_msOrNull(order.startedAt)),
        Variable<int>(_msOrNull(order.arrivedAt)),
        Variable<int>(_msOrNull(order.completedAt)),
        Variable<String>(order.checklistId),
        Variable<String>(order.syncStatus.name),
        Variable<int>(order.createdAt.millisecondsSinceEpoch),
        Variable<int>(_msOrNull(order.updatedAt)),
        Variable<String>(order.serviceType?.name),
        Variable<String>(order.vehicleId),
        Variable<String>(order.vehiclePlate),
        Variable<String>(order.teamId),
        Variable<String>(order.teamName),
        Variable<String>(checkinModeToApi(order.checkinMode)),
        Variable<String>(order.checkinPlateTail),
        // B-GUI-D1 — destino, veículo atendido e prazo.
        Variable<String>(order.destinationAddress),
        Variable<double>(order.destinationLatitude),
        Variable<double>(order.destinationLongitude),
        Variable<String>(order.attendedVehiclePlateMasked),
        Variable<String>(order.attendedVehicleModel),
        Variable<String>(order.attendedVehicleColor),
        Variable<int>(_msOrNull(order.slaDueAt)),
      ],
    );
  }

  @override
  Future<void> saveWorkOrders(List<WorkOrder> orders) async {
    for (final o in orders) {
      await saveWorkOrder(o);
    }
  }

  // ---------------------------------------------------------------------------
  // Timeline
  // ---------------------------------------------------------------------------

  @override
  Future<List<WorkOrderTimelineEvent>> loadTimeline(
    String workOrderLocalId,
  ) async {
    final rows = await _db
        .customSelect(
          'SELECT * FROM work_order_timeline '
          'WHERE work_order_local_id = ? ORDER BY occurred_at ASC',
          variables: [Variable<String>(workOrderLocalId)],
        )
        .get();
    return rows.map(_timelineFromRow).toList();
  }

  @override
  Future<void> saveTimelineEvent(WorkOrderTimelineEvent event) async {
    await _db.customInsert(
      'INSERT OR REPLACE INTO work_order_timeline '
      '(local_id, work_order_local_id, tenant_id, event_type, '
      'occurred_at, actor_user_id, note, from_status, to_status, sync_status) '
      'VALUES (?,?,?,?,?,?,?,?,?,?)',
      variables: [
        Variable<String>(event.localId),
        Variable<String>(event.workOrderLocalId),
        Variable<String>(event.tenantId),
        Variable<String>(event.eventType.name),
        Variable<int>(event.occurredAt.millisecondsSinceEpoch),
        Variable<String>(event.actorUserId),
        Variable<String>(event.note),
        Variable<String>(event.fromStatus?.name),
        Variable<String>(event.toStatus?.name),
        Variable<String>(event.syncStatus.name),
      ],
    );
  }

  // ---------------------------------------------------------------------------
  // Evidence
  // ---------------------------------------------------------------------------

  @override
  Future<void> saveEvidence(WorkOrderEvidence evidence) async {
    await _db.customInsert(
      'INSERT OR REPLACE INTO work_order_evidence '
      '(local_id, server_id, work_order_local_id, tenant_id, file_name, '
      'mime_type, size_bytes, capture_source, checksum, sync_status, '
      'upload_status, created_at, uploaded_at, upload_error_code, '
      'local_blob_ref, caption) '
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      variables: [
        Variable<String>(evidence.localId),
        Variable<String>(evidence.serverId),
        Variable<String>(evidence.workOrderLocalId),
        Variable<String>(evidence.tenantId),
        Variable<String>(evidence.fileName),
        Variable<String>(evidence.mimeType),
        Variable<int>(evidence.sizeBytes),
        Variable<String>(evidence.captureSource),
        Variable<String>(evidence.checksum),
        Variable<String>(evidence.syncStatus.name),
        Variable<String>(evidence.uploadStatus.name),
        Variable<int>(evidence.createdAt.millisecondsSinceEpoch),
        Variable<int>(_msOrNull(evidence.uploadedAt)),
        Variable<String>(evidence.uploadErrorCode),
        Variable<String>(evidence.localBlobRef),
        Variable<String>(evidence.caption),
      ],
    );
  }

  @override
  Future<void> recordEvidenceUploadSkip(
    WorkOrderEvidence observed,
    String reason,
  ) async {
    // Compare e grave num único UPDATE. IS também compara os valores nulos.
    await _db.customUpdate(
      'UPDATE work_order_evidence SET upload_error_code = ? '
      'WHERE local_id = ? AND server_id IS ? AND work_order_local_id = ? '
      'AND tenant_id = ? AND file_name = ? AND mime_type = ? '
      'AND size_bytes = ? AND capture_source = ? AND checksum IS ? '
      'AND sync_status = ? AND upload_status = ? AND created_at = ? '
      'AND uploaded_at IS ? AND upload_error_code IS ? AND local_blob_ref IS ? '
      "AND upload_error_code IS NOT 'LOCAL_BLOB_MISSING'",
      variables: [
        Variable<String>(reason),
        Variable<String>(observed.localId),
        Variable<String>(observed.serverId),
        Variable<String>(observed.workOrderLocalId),
        Variable<String>(observed.tenantId),
        Variable<String>(observed.fileName),
        Variable<String>(observed.mimeType),
        Variable<int>(observed.sizeBytes),
        Variable<String>(observed.captureSource),
        Variable<String>(observed.checksum),
        Variable<String>(observed.syncStatus.name),
        Variable<String>(observed.uploadStatus.name),
        Variable<int>(observed.createdAt.millisecondsSinceEpoch),
        Variable<int>(_msOrNull(observed.uploadedAt)),
        Variable<String>(observed.uploadErrorCode),
        Variable<String>(observed.localBlobRef),
      ],
    );
  }

  @override
  Future<List<WorkOrderEvidence>> loadEvidence(String workOrderLocalId) async {
    final rows = await _db
        .customSelect(
          'SELECT * FROM work_order_evidence '
          'WHERE work_order_local_id = ? ORDER BY created_at ASC',
          variables: [Variable<String>(workOrderLocalId)],
        )
        .get();
    return rows.map(_evidenceFromRow).toList();
  }

  @override
  Future<List<WorkOrderEvidence>> loadAllEvidence() async {
    final rows = await _db
        .customSelect(
          'SELECT * FROM work_order_evidence ORDER BY created_at ASC',
        )
        .get();
    return rows.map(_evidenceFromRow).toList();
  }

  Future<Set<String>> pendingEvidenceReceiptIds(String tenantId) async {
    final rows = await _db
        .customSelect(
          'SELECT local_id FROM work_order_evidence '
          'WHERE tenant_id = ? AND server_id IS NULL '
          'AND sync_status = ? AND upload_status = ?',
          variables: [
            Variable<String>(tenantId),
            Variable<String>(SyncStatus.pending.name),
            Variable<String>(SyncStatus.pending.name),
          ],
        )
        .get();
    return {for (final row in rows) row.read<String>('local_id')};
  }

  @override
  Future<WorkOrderEvidence?> findEvidence(String localId) async {
    final rows = await _db
        .customSelect(
          'SELECT * FROM work_order_evidence WHERE local_id = ? LIMIT 1',
          variables: [Variable<String>(localId)],
        )
        .get();
    if (rows.isEmpty) return null;
    return _evidenceFromRow(rows.first);
  }

  // ---------------------------------------------------------------------------
  // Maintenance
  // ---------------------------------------------------------------------------

  // Mesmo predicado de WorkOrderEvidence.hasPendingPhoto. A checagem fica
  // dentro da escrita para preservar a referência até quando a OS perdeu o ID.
  static const _pendingPhoto =
      'SELECT 1 FROM work_order_evidence WHERE work_order_local_id = ? '
      'AND local_blob_ref IS NOT NULL '
      "AND upload_status IN ('local', 'pending', 'failed', 'conflict') "
      "AND (upload_error_code IS NULL OR upload_error_code != 'LOCAL_BLOB_MISSING') "
      'LIMIT 1';

  /// B-SAN3-13 — uma OS e as filhas dela, numa transação: evidência, linha do tempo e materiais do prestador
  /// (`work_order_materials`, R2-6) pela `work_order_local_id`, e a linha. Molde do `clearAll`, por linha.
  @override
  Future<void> deleteWorkOrder(String localId) async {
    final id = [Variable<String>(localId)];
    await _db.transaction(() async {
      if (await _db
              .customSelect(_pendingPhoto, variables: id)
              .getSingleOrNull() !=
          null) {
        return;
      }
      await _db.customUpdate(
        'DELETE FROM work_order_evidence WHERE work_order_local_id = ?',
        variables: id,
      );
      await _db.customUpdate(
        'DELETE FROM work_order_timeline WHERE work_order_local_id = ?',
        variables: id,
      );
      await _db.customUpdate(
        'DELETE FROM work_order_materials WHERE work_order_local_id = ?',
        variables: id,
      );
      await _deleteServiceNotes(id);
      await _db.customUpdate(
        'DELETE FROM work_orders WHERE local_id = ?',
        variables: id,
      );
    });
  }

  /// B-SAN3-13 ciclo 2 (C2-01, RQ-1) — a OS reconciliada sai SÓ se o predicado do próprio DELETE provar, no SQL,
  /// que a linha não está `pending` e que nenhum material dela está fora de `synced`; as filhas só saem se a linha
  /// saiu, na MESMA transação (que segura o escritor de material de fora da trava até o commit).
  @override
  Future<bool> deleteWorkOrderUnlessPending(String localId) async {
    final id = [Variable<String>(localId)];
    return _db.transaction(() async {
      final deleted = await _db.customUpdate(
        'DELETE FROM work_orders WHERE local_id = ? '
        "AND sync_status != 'pending' "
        'AND NOT EXISTS (SELECT 1 FROM work_order_materials '
        "WHERE work_order_local_id = ? AND sync_status != 'synced') "
        'AND NOT EXISTS ($_pendingPhoto)',
        variables: [...id, ...id, ...id],
      );
      if (deleted != 1) return false;
      await _db.customUpdate(
        'DELETE FROM work_order_evidence WHERE work_order_local_id = ?',
        variables: id,
      );
      await _db.customUpdate(
        'DELETE FROM work_order_timeline WHERE work_order_local_id = ?',
        variables: id,
      );
      await _db.customUpdate(
        'DELETE FROM work_order_materials WHERE work_order_local_id = ?',
        variables: id,
      );
      await _deleteServiceNotes(id);
      return true;
    });
  }

  /// B-SAN3-15b (P9) — as notas do atendimento da OS, de TODOS os usuários, saem com ela (os dois caminhos da purga
  /// chamam este, dentro da transação deles).
  Future<void> _deleteServiceNotes(List<Variable<String>> id) async {
    await _db.customUpdate(
      'DELETE FROM work_order_service_notes WHERE work_order_local_id = ?',
      variables: id,
    );
  }

  @override
  Future<void> clearAll() async {
    await _db.customStatement('DELETE FROM work_order_evidence');
    await _db.customStatement('DELETE FROM work_order_timeline');
    await _db.customStatement('DELETE FROM work_orders');
  }

  // ---------------------------------------------------------------------------
  // Serialization helpers
  // ---------------------------------------------------------------------------

  WorkOrder _workOrderFromRow(QueryRow row) => WorkOrder(
    localId: row.read<String>('local_id'),
    serverId: row.readNullable<String>('server_id'),
    tenantId: row.read<String>('tenant_id'),
    code: row.read<String>('code'),
    title: row.read<String>('title'),
    customerName: row.read<String>('customer_name'),
    customerDocument: row.readNullable<String>('customer_document'),
    customerPhone: row.readNullable<String>('customer_phone'),
    serviceAddress: row.read<String>('service_address'),
    latitude: row.readNullable<double>('latitude'),
    longitude: row.readNullable<double>('longitude'),
    status: WorkOrderStatus.values.byName(row.read<String>('status')),
    priority: WorkOrderPriority.values.byName(row.read<String>('priority')),
    assignedUserId: row.readNullable<String>('assigned_user_id'),
    scheduledAt: _fromMs(row.readNullable<int>('scheduled_at')),
    startedAt: _fromMs(row.readNullable<int>('started_at')),
    arrivedAt: _fromMs(row.readNullable<int>('arrived_at')),
    completedAt: _fromMs(row.readNullable<int>('completed_at')),
    checklistId: row.readNullable<String>('checklist_id'),
    syncStatus: SyncStatus.values.byName(row.read<String>('sync_status')),
    createdAt: DateTime.fromMillisecondsSinceEpoch(
      row.read<int>('created_at'),
      isUtc: true,
    ),
    updatedAt: _fromMs(row.readNullable<int>('updated_at')),
    serviceType: _serviceTypeOrNull(row.readNullable<String>('service_type')),
    vehicleId: row.readNullable<String>('vehicle_id'),
    vehiclePlate: row.readNullable<String>('vehicle_plate'),
    teamId: row.readNullable<String>('team_id'),
    teamName: row.readNullable<String>('team_name'),
    checkinMode: checkinModeFromApi(row.readNullable<String>('checkin_mode')),
    checkinPlateTail: row.readNullable<String>('checkin_plate_tail'),
    destinationAddress: row.readNullable<String>('destination_address'),
    destinationLatitude: row.readNullable<double>('destination_latitude'),
    destinationLongitude: row.readNullable<double>('destination_longitude'),
    attendedVehiclePlateMasked: row.readNullable<String>(
      'attended_vehicle_plate_masked',
    ),
    attendedVehicleModel: row.readNullable<String>('attended_vehicle_model'),
    attendedVehicleColor: row.readNullable<String>('attended_vehicle_color'),
    slaDueAt: _fromMs(row.readNullable<int>('sla_due_at')),
  );

  WorkOrderTimelineEvent _timelineFromRow(QueryRow row) =>
      WorkOrderTimelineEvent(
        localId: row.read<String>('local_id'),
        workOrderLocalId: row.read<String>('work_order_local_id'),
        tenantId: row.read<String>('tenant_id'),
        eventType: WorkOrderTimelineEventType.values.byName(
          row.read<String>('event_type'),
        ),
        occurredAt: DateTime.fromMillisecondsSinceEpoch(
          row.read<int>('occurred_at'),
          isUtc: true,
        ),
        actorUserId: row.readNullable<String>('actor_user_id'),
        note: row.readNullable<String>('note'),
        fromStatus: _statusOrNull(row.readNullable<String>('from_status')),
        toStatus: _statusOrNull(row.readNullable<String>('to_status')),
        syncStatus: SyncStatus.values.byName(row.read<String>('sync_status')),
      );

  WorkOrderEvidence _evidenceFromRow(QueryRow row) {
    SyncStatus? parseStatus(String name) {
      for (final status in SyncStatus.values) {
        if (status.name == name) return status;
      }
      return null;
    }

    final sync = parseStatus(row.read<String>('sync_status'));
    final upload = parseStatus(row.read<String>('upload_status'));
    final invalid = sync == null || upload == null;
    return WorkOrderEvidence(
      localId: row.read<String>('local_id'),
      serverId: row.readNullable<String>('server_id'),
      workOrderLocalId: row.read<String>('work_order_local_id'),
      tenantId: row.read<String>('tenant_id'),
      fileName: row.read<String>('file_name'),
      mimeType: row.read<String>('mime_type'),
      sizeBytes: row.read<int>('size_bytes'),
      captureSource: row.read<String>('capture_source'),
      checksum: row.readNullable<String>('checksum'),
      syncStatus: sync ?? SyncStatus.conflict,
      // Dado desconhecido não é prova de que o blob pode ser enviado.
      uploadStatus: invalid ? SyncStatus.conflict : upload,
      createdAt: DateTime.fromMillisecondsSinceEpoch(
        row.read<int>('created_at'),
        isUtc: true,
      ),
      uploadedAt: _fromMs(row.readNullable<int>('uploaded_at')),
      uploadErrorCode: invalid
          ? 'LOCAL_STATUS_INVALID'
          : row.readNullable<String>('upload_error_code'),
      localBlobRef: row.readNullable<String>('local_blob_ref'),
      caption: row.readNullable<String>('caption'),
    );
  }

  static int? _msOrNull(DateTime? dt) => dt?.millisecondsSinceEpoch;

  static DateTime? _fromMs(int? ms) =>
      ms == null ? null : DateTime.fromMillisecondsSinceEpoch(ms, isUtc: true);

  static WorkOrderStatus? _statusOrNull(String? name) =>
      name == null ? null : WorkOrderStatus.values.byName(name);

  static WorkOrderServiceType? _serviceTypeOrNull(String? name) =>
      name == null ? null : WorkOrderServiceType.values.byName(name);
}
