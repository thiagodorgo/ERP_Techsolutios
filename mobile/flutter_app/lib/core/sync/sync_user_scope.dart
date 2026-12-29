import '../network/api_contracts.dart';
import 'sync_models.dart';
import 'sync_queue_repository.dart';
import 'sync_stalled_resolver.dart';

class SyncOwnershipError extends StateError {
  SyncOwnershipError(super.message);
}

String? _normalizeUserId(String? value) {
  final trimmed = value?.trim();
  if (trimmed == null || trimmed.isEmpty) return null;
  return trimmed;
}

bool isOwnedBy(SyncAction action, String? userId) {
  final uid = _normalizeUserId(userId);
  final owner = _normalizeUserId(action.userId);
  return uid != null && owner != null && owner == uid;
}

({List<SyncAction> mine, List<SyncAction> others, List<SyncAction> legacy})
partitionByUser(Iterable<SyncAction> actions, String? userId) {
  final uid = _normalizeUserId(userId);
  final mine = <SyncAction>[];
  final others = <SyncAction>[];
  final legacy = <SyncAction>[];

  for (final action in actions) {
    final owner = _normalizeUserId(action.userId);
    if (owner == null) {
      legacy.add(action);
    } else if (uid != null && owner == uid) {
      mine.add(action);
    } else {
      others.add(action);
    }
  }

  return (mine: mine, others: others, legacy: legacy);
}

String? _readEmployeeIdFromPayload(Map<String, Object?> payload) {
  for (final key in const <String>['employee_id', 'employeeUserId']) {
    final raw = payload[key];
    if (raw is String) {
      final normalized = _normalizeUserId(raw);
      if (normalized != null) return normalized;
    }
  }
  return null;
}

String? _legacyExpenseEmployeeId(
  SyncAction action,
  Iterable<SyncAction> allTenantActions,
) {
  final direct = _readEmployeeIdFromPayload(action.payload);
  if (direct != null) return direct;

  final rawReportLocalId = action.payload['report_local_id'];
  if (rawReportLocalId is! String || rawReportLocalId.trim().isEmpty) {
    return null;
  }
  final reportLocalId = rawReportLocalId.trim();

  for (final candidate in allTenantActions) {
    if (candidate.type != ExpenseSyncActionTypes.reportCreate) continue;
    final candidateLocalId = candidate.payload['local_id'];
    if (candidateLocalId is String &&
        candidateLocalId.trim() == reportLocalId) {
      final reportOwner = _readEmployeeIdFromPayload(candidate.payload);
      if (reportOwner != null) return reportOwner;
    }
  }
  return null;
}

/// Retorna `true` quando [action] é legada (`userId == null`) e pode ser
/// assumida pelo [userId] da sessão em vigor (S-n7: despesas cujo
/// `report.create` carrega `employee_id` de outro usuário não podem ser
/// assumidas por terceiro).
bool canAssumeLegacyAction(
  SyncAction action,
  String? userId, {
  Iterable<SyncAction> allTenantActions = const <SyncAction>[],
}) {
  final uid = _normalizeUserId(userId);
  if (uid == null) return false;
  if (_normalizeUserId(action.userId) != null) return false;

  if (ExpenseSyncActionTypes.supported.contains(action.type)) {
    final expenseEmployeeId = _legacyExpenseEmployeeId(
      action,
      allTenantActions,
    );
    if (expenseEmployeeId != null && expenseEmployeeId != uid) {
      return false;
    }
  }

  return true;
}

SyncAction assignActionToUser(
  SyncAction action,
  String userId, {
  Iterable<SyncAction> allTenantActions = const <SyncAction>[],
}) {
  final uid = _normalizeUserId(userId);
  if (uid == null) return action;
  if (!canAssumeLegacyAction(action, uid, allTenantActions: allTenantActions)) {
    return action;
  }
  return action.copyWith(userId: uid);
}

SyncAction discardLegacyAction(SyncAction action, {DateTime? discardedAt}) {
  if (_normalizeUserId(action.userId) != null) return action;
  if (!canDiscardSyncAction(action.type)) return action;

  return action.copyWith(
    status: SyncStatus.synced,
    lastErrorCode: syncDiscardedErrorCode,
    lastSafeError: syncDiscardedSafeError,
    processedAt: discardedAt ?? DateTime.now().toUtc(),
  );
}

/// B-FILA-USUARIO (Emenda 1 · A1): a única alteração permitida numa ação de
/// OUTRO dono (inclusive a legada, `userId` nulo) é o mapeamento interno que o
/// replay de OS faz ao sincronizar a criação: acrescentar `server_id` (dependente
/// genérico que já carrega `local_id`) ou `work_order_id` (foto de OS) a uma
/// ação que ainda não o tem, sem mudar status, dono nem outro campo. Não é
/// envio: a ação continua fora do `pendingForTenant` de quem não é o dono, e sai
/// já mapeada quando o dono dela estiver em sessão.
bool _isDependentServerIdMappingUpdate(SyncAction? existing, SyncAction next) {
  if (existing == null) return false;
  if (existing.type == WorkOrderSyncActionTypes.create) return false;

  // Foto de OS refere a OS por `work_order_id` (o id real): o aceite da criação
  // injeta essa chave na foto que casou com a OS aceita (por `local_id`, ou
  // resolvida via store para a foto antiga, só com `local_evidence_id`). Mesma
  // classe do `server_id` dos dependentes genéricos — mapeamento interno, não
  // envio. A foto antiga não tem `local_id` no payload, por isso a exigência de
  // `local_id` NÃO vale para foto; o chamador (`_mapDependentActions`) só mapeia
  // a foto cuja OS casa com a criação aceita.
  if (existing.type == EvidenceSyncActionTypes.workOrderPhoto) {
    return _isSingleFieldMappingUpdate(existing, next, 'work_order_id');
  }

  // Demais dependentes: o mapeamento interno só vale para quem já carrega o
  // `local_id` da OS (a prova de que a ação refere uma OS).
  final localId = existing.payload['local_id'];
  if (localId is! String || localId.trim().isEmpty) return false;

  return _isSingleFieldMappingUpdate(existing, next, 'server_id');
}

/// Verifica se [next] é [existing] com UM único campo [field] acrescentado
/// (string não vazia que ainda não existia), sem mudar nenhum outro campo
/// (status, dono, payload além da chave, etc). Estrutura exata: `existing` com a
/// chave [field] preenchida é igual a [next].
bool _isSingleFieldMappingUpdate(
  SyncAction existing,
  SyncAction next,
  String field,
) {
  final existingValue = existing.payload[field];
  if (existingValue is String && existingValue.trim().isNotEmpty) {
    return false;
  }

  final nextValue = next.payload[field];
  if (nextValue is! String || nextValue.trim().isEmpty) return false;

  final expectedLength = existing.payload.containsKey(field)
      ? existing.payload.length
      : existing.payload.length + 1;
  if (next.payload.length != expectedLength) return false;

  final expected = existing.copyWith(
    payload: <String, Object?>{...existing.payload, field: nextValue},
  );
  return expected == next;
}

class UserScopedSyncQueueRepository implements SyncQueueRepository {
  UserScopedSyncQueueRepository({
    required SyncQueueRepository queue,
    required String? Function() currentUserId,
    String? Function(String tenantId)? restrictedUserId,
  }) : _queue = queue,
       _currentUserId = currentUserId,
       _restrictedUserId = restrictedUserId;

  final SyncQueueRepository _queue;
  final String? Function() _currentUserId;
  final String? Function(String tenantId)? _restrictedUserId;

  @override
  Future<void> enqueue(SyncAction action) => _queue.enqueue(action);

  @override
  Future<List<SyncAction>> pendingForTenant(String tenantId) async {
    final uid = _normalizeUserId(_currentUserId());
    if (uid == null) return const <SyncAction>[];
    final pending = await _queue.pendingForTenant(tenantId);
    return pending
        .where((action) => isOwnedBy(action, uid))
        .toList(growable: false);
  }

  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) =>
      _queue.actionsForTenant(tenantId);

  Future<List<SyncAction>> ownedActionsForTenant(String tenantId) async {
    final uid = _normalizeUserId(_currentUserId());
    if (uid == null) return const [];
    final actions = await _queue.actionsForTenant(tenantId);
    return actions.where((action) => isOwnedBy(action, uid)).toList();
  }

  @override
  Future<void> update(SyncAction action) async {
    final uid = _normalizeUserId(_currentUserId());
    final existingActions = await _queue.actionsForTenant(action.tenantId);
    SyncAction? existing;
    for (final candidate in existingActions) {
      if (candidate.clientActionId == action.clientActionId) {
        existing = candidate;
        break;
      }
    }
    final target = existing ?? action;
    final ownedByCurrentSession =
        isOwnedBy(target, uid) && isOwnedBy(action, uid);
    // Durante a restrição, só termina uma tentativa já começada pelo dono.
    final restrictedOwner = _restrictedUserId?.call(action.tenantId);
    final restrictedOwnAction =
        isOwnedBy(target, restrictedOwner) &&
        isOwnedBy(action, restrictedOwner);
    final finishingInFlight =
        restrictedOwnAction &&
        existing?.status == SyncStatus.syncing &&
        action.status != SyncStatus.syncing;
    final mappingAcceptedReport =
        restrictedOwnAction &&
        existing != null &&
        (action.type == ExpenseSyncActionTypes.itemCreate ||
            action.type == ExpenseSyncActionTypes.reportSubmit) &&
        _isSingleFieldMappingUpdate(existing, action, 'report_id');
    if (!ownedByCurrentSession &&
        !finishingInFlight &&
        !mappingAcceptedReport &&
        !_isDependentServerIdMappingUpdate(existing, action)) {
      throw SyncOwnershipError(
        'Ação pertence a outro usuário e não pode ser alterada nesta sessão.',
      );
    }
    await _queue.update(action);
  }
}
