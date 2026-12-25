// Atualização de versão: a versão anterior deixava o código da tentativa que
// falhou numa ação JÁ ACEITA. A foto tem de subir; o que continua barrado fica
// com motivo gravado e visível.
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload_gate.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

const _t = 'org-a';
const _id = 'woevid-local-v';
const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _t, displayName: 'A'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:update'}),
);
final _bytes = Uint8List.fromList([4, 2, 0]);

SyncAction _action({
  String? userId = 'pessoa-a',
  String? code,
  SyncStatus status = SyncStatus.synced,
  String evidenceId = 'srv-ev',
}) => SyncAction(
  clientActionId: _id,
  tenantId: _t,
  userId: userId,
  type: EvidenceSyncActionTypes.workOrderPhoto,
  payload: {'local_evidence_id': _id, 'evidence_id': evidenceId},
  status: status,
  createdAt: DateTime.utc(2026),
  lastErrorCode: code,
);

WorkOrderEvidence _photo(String blob, {String? motive}) => WorkOrderEvidence(
  localId: _id,
  serverId: 'srv-ev',
  workOrderLocalId: 'wo-1',
  tenantId: _t,
  fileName: 'p.jpg',
  mimeType: 'image/jpeg',
  sizeBytes: 3,
  captureSource: 'camera',
  checksum: sha256.convert(_bytes).toString(),
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026),
  localBlobRef: blob,
  uploadErrorCode: motive,
);

class _UploadApi implements EvidenceUploadApi {
  int calls = 0;
  @override
  Future<EvidenceUploadResponse> upload(EvidenceUploadRequest r) async {
    calls++;
    return EvidenceUploadResponse(
      evidenceId: r.evidenceId,
      fileId: 'f',
      status: 'uploaded',
      sizeBytes: r.sizeBytes,
      contentType: r.contentType,
      sha256: r.sha256,
      uploadedAt: DateTime.utc(2026),
    );
  }
}

/// Uma passada do envio pelo provider de produção, fila e banco reais.
Future<(int, WorkOrderEvidence)> _pass(
  SyncAction action, {
  String owner = 'pessoa-a',
}) async {
  final db = AppDatabase(NativeDatabase.memory());
  addTearDown(db.close);
  final store = DriftWorkOrderLocalStore(db);
  final blobs = InMemoryEvidenceBlobStore();
  await store.saveEvidence(
    _photo(await blobs.save(_bytes, contentType: 'image/jpeg')),
  );
  final api = _UploadApi();
  final c = ProviderContainer(
    overrides: [
      appDatabaseProvider.overrideWithValue(db),
      currentSyncUserIdProvider.overrideWithValue(owner),
      sessionKeyProvider.overrideWithValue('s'),
      bootstrapSessionProvider.overrideWith((_) async => _session),
      evidenceBlobStoreProvider.overrideWithValue(blobs),
      evidenceUploadApiProvider.overrideWithValue(api),
    ],
  );
  addTearDown(c.dispose);
  await c.read(bootstrapSessionProvider.future);
  await c.read(syncQueueRepositoryProvider).enqueue(action);
  await c.read(evidenceBinaryUploadServiceProvider).uploadTenant(_t);
  return (api.calls, (await store.findEvidence(_id))!);
}

void main() {
  for (final code in [
    'NETWORK_ERROR',
    'MISSING_RESULT',
    'SESSION_EXPIRED',
    'SESSION_CHANGED',
    'SYNC_INTERRUPTED',
    'SYNC_BUSY',
    'SERVICE_UNAVAILABLE',
    'evidence_index_unavailable',
    'sync_server_version_kept',
  ]) {
    test('aceita na versão anterior com resto $code volta a subir', () async {
      final (calls, photo) = await _pass(_action(code: code));
      expect(calls, 1);
      expect(photo.uploadStatus, SyncStatus.synced);
      expect(photo.uploadErrorCode, isNull);
    });
  }

  final barred = <String, (SyncAction, String)>{
    'descartada': (_action(code: 'DISCARDED_BY_TECHNICIAN'), photoDiscarded),
    'substituída': (_action(code: 'SUPERSEDED_BY_SERVER'), photoDiscarded),
    'recusa': (_action(code: 'EVIDENCE_REJECTED'), photoCheckRecord),
    'conflito': (_action(code: 'EVIDENCE_CONFLICT'), photoCheckRecord),
    'código desconhecido': (_action(code: 'codigo_novo'), photoCheckRecord),
    'outro recibo': (_action(evidenceId: 'x'), photoCheckRecord),
    'ainda pendente': (_action(status: SyncStatus.pending), photoWaitingRecord),
    'sem dono': (_action(userId: null, code: 'NETWORK_ERROR'), photoUnclaimed),
    'outro dono': (_action(userId: 'pessoa-b'), photoOtherUser),
  };
  for (final entry in barred.entries) {
    test('não sobe e grava o motivo: ${entry.key}', () async {
      final (calls, photo) = await _pass(entry.value.$1);
      expect(calls, 0);
      expect(photo.uploadStatus, SyncStatus.pending);
      expect(photo.uploadErrorCode, entry.value.$2);
      expect(photo.localBlobRef, isNotNull);
    });
  }

  Future<InMemorySyncActionStore> screen(
    WidgetTester tester,
    SyncAction action,
    String motive,
  ) async {
    final queue = InMemorySyncActionStore([action]);
    final store = InMemoryWorkOrderLocalStore();
    await store.saveEvidence(_photo('evidence-blob:x', motive: motive));
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          syncActionStoreProvider.overrideWithValue(queue),
          currentSyncUserIdProvider.overrideWithValue('pessoa-a'),
          expenseLocalStoreProvider.overrideWithValue(
            InMemoryExpenseLocalStore(),
          ),
          workOrderLocalStoreProvider.overrideWithValue(store),
          bootstrapSessionProvider.overrideWith((_) async => _session),
        ],
        child: MaterialApp.router(
          theme: ErpMobileTheme.light(),
          routerConfig: GoRouter(
            routes: [GoRoute(path: '/', builder: (_, _) => const SyncScreen())],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    return queue;
  }

  testWidgets('foto sem usuário aparece com motivo e Assumir', (tester) async {
    final queue = await screen(tester, _action(userId: null), photoUnclaimed);
    expect(find.text('Foto da OS não enviada'), findsOneWidget);
    await tester.tap(find.text('Assumir'));
    await tester.pumpAndSettle();
    expect((await queue.load()).single.userId, 'pessoa-a');
  });

  testWidgets('envio a confirmar oferece Tentar de novo', (tester) async {
    final queue = await screen(
      tester,
      _action(code: 'EVIDENCE_REJECTED'),
      photoCheckRecord,
    );
    await tester.tap(find.text('Tentar de novo'));
    await tester.pumpAndSettle();
    final saved = (await queue.load()).single;
    expect(saved.status, SyncStatus.pending);
    expect(saved.lastErrorCode, isNull);
  });

  testWidgets('foto de outro usuário mostra o motivo sem ação', (tester) async {
    await screen(tester, _action(userId: 'pessoa-b'), photoOtherUser);
    expect(find.text('Foto da OS não enviada'), findsOneWidget);
    expect(find.text('Assumir'), findsNothing);
    expect(find.text('Tentar de novo'), findsNothing);
  });
}
