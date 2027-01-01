import '../bootstrap/bootstrap_session_match.dart';
import '../../features/work_orders/data/work_order_repository.dart';
import '../bootstrap/bootstrap_repository.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../auth/auth_notifier.dart';
import '../../features/auth/auth_models.dart';
import '../evidence/evidence_blob_store.dart';
import '../evidence/evidence_sync.dart';
import '../evidence/evidence_upload.dart';
import '../evidence/evidence_upload_gate.dart';
import '../local_db/database_provider.dart';
import '../local_db/drift_work_order_local_store.dart';
import '../local_db/drift_sync_action_store.dart';
import '../local_db/drift_checklist_local_store.dart';
import '../../features/checklists/data/checklist_attachment_upload.dart';
import '../location/device_location_provider.dart';
import '../location/field_location_api.dart';
import '../location/field_location_service.dart';
import '../location/field_location_store.dart';
import '../location/geolocator_device_location_provider.dart';
import '../location/location_consent_providers.dart';
import '../location/location_consent_store.dart';
import '../network/api_contracts.dart';
import '../../features/work_orders/data/work_order_local_store.dart';
import '../../features/work_orders/domain/tow_intake_draft.dart';
import '../../features/work_orders/domain/work_order_models.dart';
import '../../features/work_orders/data/work_order_conflict_resolution_service.dart';
import '../../features/expenses/data/expense_repository.dart';
import '../../features/expenses/data/expense_situation_sync.dart';
import '../../features/expenses/data/expense_sync_entity_updater.dart';
import '../../features/prestador/data/prestador_repository.dart';
import '../../features/checklists/data/entry_charge_remote_api.dart';
import '../../features/checklists/data/entry_charge_repository.dart';
import '../../features/checklists/data/entry_charge_sync_replay_service.dart';
import 'sync_action_factory.dart';
import 'sync_action_store.dart';
import 'sync_engine.dart';
import 'sync_models.dart';
import 'sync_queue_repository.dart';
import 'sync_queue_reclaim_service.dart';
import 'sync_replay_service.dart';
import 'expense_receipt_sync.dart';
import 'expense_conflict_recovery.dart';
import 'inventory_sync_replay_service.dart';
import 'sync_user_scope.dart';
import '../auth/session_http_client.dart';

final syncActionStoreProvider = Provider<SyncActionStore>(
  (ref) => DriftSyncActionStore(ref.watch(appDatabaseProvider)),
);

final syncQueueRepositoryProvider = Provider<SyncQueueRepository>(
  (ref) => PersistentSyncQueueRepository(ref.watch(syncActionStoreProvider)),
);

final syncQueueReclaimServiceProvider = Provider<SyncQueueReclaimService>(
  (ref) => SyncQueueReclaimService(
    queue: ref.watch(syncQueueRepositoryProvider),
    expenseChannelOff: () => ref.read(expenseSyncChannelOffProvider),
  ),
);

final currentSyncUserIdProvider = Provider<String?>((ref) {
  return ref.watch(
    authStateProvider.select((value) {
      final auth = value.asData?.value;
      // A sessão de dados pessoais guarda sua identidade local, sem se
      // tornar dona ativa do replay nem repassar ações a outra sessão.
      if (auth == null || !auth.isAuthenticated) return null;
      final sub = auth.session?.user.sub.trim();
      return sub == null || sub.isEmpty ? null : sub;
    }),
  );
});

final expenseConflictRecoveryProvider = Provider<ExpenseConflictRecovery>((
  ref,
) {
  final config = ref.watch(authenticatedApiConfigProvider);
  final sessionKey = ref.watch(sessionKeyProvider);
  final dio = config.accessToken == null || sessionKey == null
      ? null
      : sessionHttpClient(ref, config);
  return ExpenseConflictRecovery(
    queue: ref.watch(syncQueueRepositoryProvider),
    client: dio,
    allowed: (action) {
      final auth = ref.read(authStateProvider).asData?.value;
      final session = auth?.session;
      return sessionKey != null &&
          ref.read(sessionKeyProvider) == sessionKey &&
          auth?.isAuthenticated == true &&
          session != null &&
          session.user.sub == action.userId &&
          session.user.tenantId == action.tenantId;
    },
  );
});

final syncActionFactoryProvider = Provider<SyncActionFactory>(
  (ref) => SyncActionFactory(
    currentUserId: () => ref.read(currentSyncUserIdProvider),
  ),
);

/// B-APP-SESSAO-RENOVA (D8): o dono da fila na passada de replay. Com sessão
/// autenticada, é a pessoa dela (o `currentSyncUserIdProvider`); com a sessão
/// expirada, é a pessoa da sessão que morreu (`expiredOwnerSub`), para o lote
/// que levou 401 conseguir voltar as ações dela a `pending`. Só o replay lê
/// este dono: a fábrica de ações e o consentimento seguem com o
/// `currentSyncUserIdProvider` (falha fechada).
final syncQueueOwnerIdProvider = Provider<String?>((ref) {
  final current = ref.watch(currentSyncUserIdProvider);
  if (current != null) return current;
  final auth = ref
      .watch(authStateProvider)
      .maybeWhen(data: (state) => state, orElse: () => null);
  if (auth == null || auth.status != AuthStatus.expired) return null;
  final sub = auth.expiredOwnerSub?.trim();
  if (sub == null || sub.isEmpty) return null;
  return sub;
});

final replaySyncQueueRepositoryProvider = Provider<SyncQueueRepository>(
  (ref) => UserScopedSyncQueueRepository(
    queue: ref.watch(syncQueueRepositoryProvider),
    currentUserId: () => ref.read(syncQueueOwnerIdProvider),
    restrictedUserId: (tenantId) {
      final auth = ref.read(authStateProvider).asData?.value;
      final user = auth?.session?.user;
      if (auth?.isPersonalDataRestricted != true ||
          user?.tenantId != tenantId) {
        return null;
      }
      return user?.sub;
    },
  ),
);

final entryChargeRemoteApiProvider = Provider<EntryChargeRemoteApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) return const PendingEntryChargeRemoteApi();
  return DioEntryChargeRemoteApi(
    sessionHttpClient(ref, config),
    beginSession: () => _beginQueueSession(ref),
  );
});

final entryChargeRepositoryProvider = Provider<EntryChargeRepository>(
  (ref) => EntryChargeRepository(
    api: ref.watch(entryChargeRemoteApiProvider),
    queue: ref.watch(replaySyncQueueRepositoryProvider),
    actionFactory: ref.watch(syncActionFactoryProvider),
  ),
);

final entryChargeSyncReplayServiceProvider =
    Provider<EntryChargeSyncReplayService>((ref) {
      final queue = ref.watch(syncQueueRepositoryProvider);
      return EntryChargeSyncReplayService(
        beginSession: () => _beginQueueSession(ref),
        recoveryQueue: queue,
        queue: ref.watch(replaySyncQueueRepositoryProvider),
        api: ref.watch(entryChargeRemoteApiProvider),
      );
    });

bool Function() _beginQueueSession(Ref ref) {
  if (!ref.mounted) return () => false;
  final epoch = ref.read(authStateProvider.notifier).epoch;
  if (!ref.mounted) return () => false;
  final auth = ref.read(authStateProvider).asData?.value;
  final user = auth?.session?.user;
  if (auth?.isAuthenticated != true || user == null) return () => false;
  return () {
    if (!ref.mounted || ref.read(authStateProvider.notifier).epoch != epoch) {
      return false;
    }
    if (!ref.mounted) return false;
    final current = ref.read(authStateProvider).asData?.value;
    final currentUser = current?.session?.user;
    return current?.isAuthenticated == true &&
        currentUser?.sub == user.sub &&
        currentUser?.tenantId == user.tenantId;
  };
}

final expenseSyncApiProvider = Provider<ExpenseSyncApi>(
  (ref) => MockExpenseSyncApi(SyncApiResult.success),
);

final syncEngineProvider = Provider<SyncEngine>((ref) {
  return SyncEngine(
    queue: ref.watch(syncQueueRepositoryProvider),
    api: ref.watch(expenseSyncApiProvider),
  );
});

final _fieldLocationFallbackStore = InMemoryFieldLocationStore();

final fieldLocationStoreProvider = Provider<FieldLocationStore>((ref) {
  try {
    return DriftFieldLocationStore(ref.watch(appDatabaseProvider));
  } catch (_) {
    return _fieldLocationFallbackStore;
  }
});

final towIntakeDraftStoreProvider = Provider<TowIntakeDraftStore>(
  (_) => SecureTowIntakeDraftStore(const FlutterSecureStorage()),
);

/// O consentimento de localização da PESSOA da sessão (B-SAN3-17, P2). O dono é
/// resolvido na hora de cada leitura e escrita; o provider não vigia nada, para
/// não reconstruir o serviço de captura (long-lived) a cada troca de sessão.
final locationConsentStoreProvider = Provider<LocationConsentStore>((ref) {
  return SecureLocationConsentStore(
    const FlutterSecureStorage(),
    ownerResolver: () => locationConsentOwnerOf(ref),
  );
});

final geolocatorLocationPortProvider = Provider<GeolocatorLocationPort>(
  (ref) => const NativeGeolocatorLocationPort(),
);

final deviceLocationProvider = Provider<DeviceLocationProvider>(
  (ref) => GeolocatorDeviceLocationProvider(
    port: ref.watch(geolocatorLocationPortProvider),
    consentStore: ref.watch(locationConsentStoreProvider),
  ),
);

final fieldLocationApiProvider = Provider<FieldLocationApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingFieldLocationApi();
  }

  return DioFieldLocationApi(sessionHttpClient(ref, config));
});

final fieldLocationSyncServiceProvider = Provider<FieldLocationSyncService>(
  (ref) => FieldLocationSyncService(
    store: ref.watch(fieldLocationStoreProvider),
    api: ref.watch(fieldLocationApiProvider),
    deviceLocationProvider: ref.watch(deviceLocationProvider),
    consentSync: ref.watch(locationConsentSyncProvider),
  ),
);

final syncBatchApiProvider = Provider<ExpenseSyncBatchApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    // Enquanto a sessão ainda não foi resolvida, o canal de despesas segue
    // "não ativado" (Pending); resolvido sem token, vira Sessionless no-op.
    final authState = ref.watch(authStateProvider);
    if (authState.hasValue) {
      return const SessionlessExpenseSyncBatchApi();
    }
    return const PendingBackendExpenseSyncBatchApi();
  }

  return DioExpenseSyncBatchApi(sessionHttpClient(ref, config));
});

final syncReplayServiceProvider = Provider<SyncReplayService>((ref) {
  final api = ref.watch(syncBatchApiProvider);
  // O bootstrap pode ser descartado pelo 403 de um lote posterior. A resposta
  // já aceita precisa do repositório da sessão que fez o envio.
  final repository = api is DioExpenseSyncBatchApi
      ? ref.read(expenseRepositoryProvider)
      : null;
  LocalExpenseRepository expenseRepository() =>
      repository ?? ref.read(expenseRepositoryProvider);
  return SyncReplayService(
    queue: ref.watch(replaySyncQueueRepositoryProvider),
    api: api,
    supportedActionTypes: ExpenseSyncActionTypes.backendSupported,
    entityUpdater: (action, result, status) async {
      await buildExpenseSyncEntityUpdater(expenseRepository())(
        action,
        result,
        status,
      );
    },
    serverIdForReport: (reportLocalId) =>
        expenseRepository().serverIdForReport(reportLocalId),
  );
});

final expenseSyncChannelOffProvider = Provider<bool>(
  (ref) => ref.watch(syncReplayServiceProvider).channelOff,
);

final workOrderSyncBatchApiProvider = Provider<WorkOrderSyncBatchApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingBackendWorkOrderSyncBatchApi();
  }

  return DioWorkOrderSyncBatchApi(sessionHttpClient(ref, config));
});

final workOrderSyncReplayServiceProvider = Provider<WorkOrderSyncReplayService>((
  ref,
) {
  final store = DriftWorkOrderLocalStore(ref.watch(appDatabaseProvider));
  final queue = ref.watch(replaySyncQueueRepositoryProvider);
  return WorkOrderSyncReplayService(
    queue: queue,
    api: ref.watch(workOrderSyncBatchApiProvider),
    towIntakeDraftStore: ref.watch(towIntakeDraftStoreProvider),
    entityUpdater: buildWorkOrderSyncEntityUpdater(store, queue: queue),
    canRecoverCreation: (action) =>
        isOwnedBy(action, ref.read(syncQueueOwnerIdProvider)),
    // Fatia B — foto antiga (sem `local_id`) de OS criada sem internet: o aceite
    // da criação resolve o `workOrderLocalId` pelo `local_evidence_id` no store.
    evidenceLocalResolver: (localEvidenceId) async =>
        (await store.findEvidence(localEvidenceId))?.workOrderLocalId,
  );
});

final inventorySyncBatchApiProvider = Provider<InventorySyncBatchApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingBackendInventorySyncBatchApi();
  }

  return DioInventorySyncBatchApi(sessionHttpClient(ref, config));
});

final inventorySyncReplayServiceProvider = Provider<InventorySyncReplayService>(
  (ref) {
    final api = ref.watch(inventorySyncBatchApiProvider);
    final repository = api is DioInventorySyncBatchApi
        ? ref.read(prestadorRepositoryProvider)
        : null;
    return InventorySyncReplayService(
      queue: ref.watch(replaySyncQueueRepositoryProvider),
      api: api,
      workOrders: DriftWorkOrderLocalStore(ref.watch(appDatabaseProvider)),
      entityUpdater: (action, result, status) async {
        final localId = action.payload['material_local_id'];
        if (localId is! String || localId.trim().isEmpty) return;
        final PrestadorRepository prestador =
            repository ?? ref.read(prestadorRepositoryProvider);
        await prestador.applyMaterialSyncStatus(localId.trim(), status);
      },
    );
  },
);

final workOrderConflictResolutionServiceProvider =
    Provider<WorkOrderConflictResolutionService>((ref) {
      return WorkOrderConflictResolutionService(
        fetchServerOrder: ref.watch(workOrderRemoteApiProvider)?.fetchWorkOrder,
        isCurrentTenant: (tenantId) {
          final session = ref.read(bootstrapSessionProvider).asData?.value;
          final auth = ref.read(authStateProvider).asData?.value;
          return session != null &&
              session.activeTenant.tenantId == tenantId &&
              bootstrapMatchesLiveSession(session, auth);
        },
        queue: ref.watch(replaySyncQueueRepositoryProvider),
        store: DriftWorkOrderLocalStore(ref.watch(appDatabaseProvider)),
      );
    });

WorkOrderSyncEntityUpdater buildWorkOrderSyncEntityUpdater(
  WorkOrderLocalStore store, {
  SyncQueueRepository? queue,
}) {
  return (action, result, status) async {
    final rawLocalId = action.payload['local_id'];
    if (rawLocalId is! String || rawLocalId.trim().isEmpty) return;

    final localId = rawLocalId.trim();
    final orders = await store.loadWorkOrders();
    for (final current in orders) {
      if (current.localId != localId || current.tenantId != action.tenantId) {
        continue;
      }

      // A recuperação recebe a criação já sincronizada. Nunca sobrescreve um
      // id que já existe nem apaga o selo de alterações posteriores pendentes.
      if (action.status == SyncStatus.synced &&
          action.type == WorkOrderSyncActionTypes.create) {
        if (current.serverId != null && current.serverId!.trim().isNotEmpty) {
          return;
        }
        final pending = queue == null
            ? <SyncAction>[]
            : await queue.actionsForTenant(action.tenantId);
        final hasLaterWork = pending.any(
          (other) =>
              other.clientActionId != action.clientActionId &&
              other.status != SyncStatus.synced &&
              other.payload['local_id'] == localId &&
              (other.type.startsWith('work_order.') ||
                  other.type.startsWith('work_order_material.')),
        );
        await store.saveWorkOrder(
          current.copyWith(
            serverId: result.resultRef,
            syncStatus:
                !hasLaterWork && current.syncStatus == SyncStatus.pending
                ? SyncStatus.synced
                : current.syncStatus,
          ),
        );
        return;
      }

      final next = switch (status) {
        SyncStatus.synced => current.copyWith(
          syncStatus: SyncStatus.synced,
          serverId: result.resultRef ?? current.serverId,
        ),
        SyncStatus.conflict => current.copyWith(
          syncStatus: SyncStatus.conflict,
        ),
        SyncStatus.failed when action.type == WorkOrderSyncActionTypes.create =>
          current.copyWith(syncStatus: SyncStatus.failed),
        _ => current,
      };

      if (next != current) {
        await store.saveWorkOrder(next);
      }
      return;
    }
  };
}

final checklistSyncBatchApiProvider = Provider<ChecklistSyncBatchApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingBackendChecklistSyncBatchApi();
  }

  return DioChecklistSyncBatchApi(sessionHttpClient(ref, config));
});

final checklistSyncReplayServiceProvider = Provider<ChecklistSyncReplayService>((
  ref,
) {
  // Guardado aqui: se o acesso for renovado no meio do envio, este `ref` já não pode ser lido.
  final store = DriftChecklistLocalStore(ref.watch(appDatabaseProvider));
  // PR-B: o ciclo completo do guincheiro (menos run.create) é replay-elegível
  // agora que o app baixa o server_run_id da run pré-criada pelo despacho.
  return ChecklistSyncReplayService(
    queue: ref.watch(replaySyncQueueRepositoryProvider),
    api: ref.watch(checklistSyncBatchApiProvider),
    beginSession: () => _beginQueueSession(ref),
    recoveryQueue: ref.watch(syncQueueRepositoryProvider),
    supportedActionTypes: backendChecklistActionTypes,
    extraEligibility: checklistActionReadyForBackend,
    prepareAction: (action) =>
        prepareAcknowledgementSignatureAction(action, store),
  );
});

final evidenceSyncBatchApiProvider = Provider<EvidenceSyncBatchApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingEvidenceSyncBatchApi();
  }

  return DioEvidenceSyncBatchApi(sessionHttpClient(ref, config));
});

final evidenceSyncReplayServiceProvider = Provider<EvidenceSyncReplayService>((
  ref,
) {
  final store = DriftWorkOrderLocalStore(ref.watch(appDatabaseProvider));
  final recoveryQueue = ref.watch(syncQueueRepositoryProvider);
  return EvidenceSyncReplayService(
    queue: ref.watch(replaySyncQueueRepositoryProvider),
    // Mantém uma única passada por organização mesmo se o cliente mudar.
    api: _EvidenceBatchSender(
      (actions) => ref.read(evidenceSyncBatchApiProvider).sendBatch(actions),
    ),
    entityUpdater: buildEvidenceSyncEntityUpdater(store),
    pendingReceiptIds: store.pendingEvidenceReceiptIds,
    beginSession: () => _beginQueueSession(ref),
    restorePending: (marked, pending) =>
        restoreInterruptedReplay(recoveryQueue, marked, pending),
  );
});

class _EvidenceBatchSender implements EvidenceSyncBatchApi {
  const _EvidenceBatchSender(this._send);

  final Future<EvidenceSyncBatchResponse> Function(List<SyncAction>) _send;

  @override
  Future<EvidenceSyncBatchResponse> sendBatch(List<SyncAction> actions) =>
      _send(actions);
}

EvidenceSyncEntityUpdater buildEvidenceSyncEntityUpdater(
  WorkOrderLocalStore store,
) {
  return (action, result, status, {alive}) async {
    final rawLocalEvidenceId =
        action.payload['local_evidence_id'] ?? action.clientActionId;
    if (rawLocalEvidenceId is! String || rawLocalEvidenceId.trim().isEmpty) {
      return;
    }

    final current = await store.findEvidence(rawLocalEvidenceId.trim());
    if (alive?.call() == false ||
        current == null ||
        current.tenantId != action.tenantId) {
      return;
    }
    if (action.status == SyncStatus.synced &&
        (current.serverId != null ||
            current.syncStatus != SyncStatus.pending ||
            current.uploadStatus != SyncStatus.pending)) {
      return;
    }

    final next = switch (status) {
      SyncStatus.synced => current.copyWith(
        syncStatus: SyncStatus.synced,
        serverId: result?.evidenceId ?? current.serverId,
        uploadStatus: current.localBlobRef == null
            ? current.uploadStatus
            : SyncStatus.pending,
      ),
      SyncStatus.conflict => current.copyWith(
        syncStatus: SyncStatus.conflict,
        uploadStatus: SyncStatus.conflict,
      ),
      _ => current,
    };

    if (next != current) {
      await store.saveEvidence(next);
    }
  };
}

final evidenceUploadApiProvider = Provider<EvidenceUploadApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingEvidenceUploadApi();
  }

  return DioEvidenceUploadApi(sessionHttpClient(ref, config));
});

// B-RDV-COMPROVANTE — API e replay multipart do comprovante de despesa.
final expenseReceiptUploadApiProvider = Provider<ExpenseReceiptUploadApi>((
  ref,
) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingExpenseReceiptUploadApi();
  }

  return DioExpenseReceiptUploadApi(sessionHttpClient(ref, config));
});

final expenseReceiptSyncServiceProvider = Provider<ExpenseReceiptSyncService>(
  (ref) => ExpenseReceiptSyncService(
    // A fila escopada por usuario (B-FILA-USUARIO): so as acoes da sessao.
    queue: ref.watch(replaySyncQueueRepositoryProvider),
    repository: ref.watch(expenseRepositoryProvider),
    blobStore: ref.watch(evidenceBlobStoreProvider),
    api: ref.watch(expenseReceiptUploadApiProvider),
  ),
);

final expenseSituationApiProvider = Provider<ExpenseSituationApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) return const PendingExpenseSituationApi();

  return DioExpenseSituationApi(sessionHttpClient(ref, config));
});

final expenseSituationSyncServiceProvider =
    Provider<ExpenseSituationSyncService>((ref) {
      final repository = ref.watch(expenseRepositoryProvider);
      return ExpenseSituationSyncService(
        queue: ref.watch(replaySyncQueueRepositoryProvider),
        repository: repository,
        api: ref.watch(expenseSituationApiProvider),
        // A resposta de uma sessão que já saiu não é gravada.
        isCurrent: () =>
            ref.mounted &&
            identical(ref.read(expenseRepositoryProvider), repository),
      );
    });

/// Abrir Despesas consulta a situação uma vez; a tela se refaz quando a resposta chega.
final expenseSituationRefreshProvider = FutureProvider.autoDispose<void>((ref) {
  final session = ref.watch(bootstrapSessionProvider).asData?.value;
  if (session == null) return null;
  return ref
      .watch(expenseSituationSyncServiceProvider)
      .refresh(session.activeTenant.tenantId);
});

final evidenceBinaryUploadServiceProvider =
    Provider<EvidenceBinaryUploadService>((ref) {
      final owner = ref.watch(currentSyncUserIdProvider);
      final sessionKey = ref.watch(sessionKeyProvider);
      final queue = ref.watch(syncQueueRepositoryProvider);
      bool sameSession(WorkOrderEvidence item) =>
          ref.mounted &&
          owner != null &&
          sessionKey != null &&
          ref.read(currentSyncUserIdProvider) == owner &&
          ref.read(sessionKeyProvider) == sessionKey &&
          ref
                  .read(bootstrapSessionProvider)
                  .asData
                  ?.value
                  .activeTenant
                  .tenantId ==
              item.tenantId;
      return EvidenceBinaryUploadService(
        store: DriftWorkOrderLocalStore(ref.watch(appDatabaseProvider)),
        blobStore: ref.watch(evidenceBlobStoreProvider),
        api: ref.watch(evidenceUploadApiProvider),
        canUpload: (item) async {
          if (!sameSession(item)) return false;
          final actions = await queue.actionsForTenant(item.tenantId);
          if (!sameSession(item)) return false;
          return photoUploadBlockReason(item, actions, owner) == null;
        },
        skipReason: (item) async {
          if (!sameSession(item)) return null;
          final actions = await queue.actionsForTenant(item.tenantId);
          if (!sameSession(item)) return null;
          return photoUploadBlockReason(item, actions, owner);
        },
      );
    });
