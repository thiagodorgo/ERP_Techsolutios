import 'dart:io';
import 'dart:typed_data';

import 'package:drift/drift.dart' as drift;
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/sync/expense_receipt_sync.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets(
    '[CA-01] catálogo RDV tem nove categorias, acentos e dano exige foto e comprovante',
    (tester) async {
      appRouter.go('/expenses/PC-local-1/items/new');
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            expenseLocalStoreProvider.overrideWithValue(
              InMemoryExpenseLocalStore(),
            ),
            syncActionStoreProvider.overrideWithValue(
              InMemorySyncActionStore(),
            ),
          ],
          child: MaterialApp.router(routerConfig: appRouter),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Combustível'));
      await tester.pumpAndSettle();
      expect(find.text('Alimentação'), findsOneWidget);
      expect(find.text('Pedágio'), findsOneWidget);
      await tester.tap(find.text('Dano').last);
      await tester.pumpAndSettle();

      expect(find.text('Viatura'), findsOneWidget);
      expect(
        find.widgetWithText(TextFormField, 'Descrição do dano'),
        findsOneWidget,
      );
      expect(find.text('Adicionar foto'), findsOneWidget);
      expect(find.text('Adicionar comprovante'), findsOneWidget);

      await tester.enterText(find.widgetWithText(TextField, 'Valor'), '125,50');
      await tester.scrollUntilVisible(
        find.text('Salvar gasto'),
        300,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.drag(find.byType(Scrollable).first, const Offset(0, -180));
      await tester.pump();
      await tester.tap(find.byType(FilledButton));
      await tester.pump();

      expect(
        find.text('Adicione a foto do dano e o comprovante.'),
        findsOneWidget,
      );
      expect(
        find.text('Salvar gasto'),
        findsOneWidget,
        reason: 'o rascunho permanece na tela quando faltam evidências',
      );
    },
  );

  test('[CA-08] erro preserva ação e blob até uploaded', () async {
    final s = await _receiptScenario();
    final service = ExpenseReceiptSyncService(
      queue: s.queue,
      repository: s.repository,
      blobStore: s.blobStore,
      api: _ReceiptApi([
        const ExpenseReceiptUploadResponse(
          receiptId: 'pending-review',
          uploadStatus: 'pending_review',
        ),
      ]),
    );

    final result = await service.uploadTenant('tenant-demo');
    expect(result.conflicts, hasLength(1));
    expect(await s.blobStore.load(s.blobRef), isNotNull);
    final action = (await s.queue.actionsForTenant(
      'tenant-demo',
    )).singleWhere((item) => item.clientActionId == s.action.clientActionId);
    expect(action.status, SyncStatus.conflict);

    await s.queue.update(action.copyWith(status: SyncStatus.pending));
    final timeoutService = ExpenseReceiptSyncService(
      queue: s.queue,
      repository: s.repository,
      blobStore: s.blobStore,
      api: _ReceiptApi([const ApiNetworkError()]),
    );
    await timeoutService.uploadTenant('tenant-demo');
    expect(await s.blobStore.load(s.blobRef), isNotNull);
  });

  test(
    '[CA-01] migração Drift 19→20 preserva rascunho e campos de Frota após reabrir',
    () async {
      final dir = await Directory.systemTemp.createTemp('b-frota-rdv-');
      addTearDown(() => dir.delete(recursive: true));
      final path = '${dir.path}/rdv.db';
      final legacy = _LegacyExpenseDb(NativeDatabase(File(path)));
      await legacy.customSelect('SELECT 1').get();
      await legacy.customStatement(
        "INSERT INTO expense_items "
        "(local_id,tenant_id,report_local_id,category_id,amount,date,city,vendor_name,server_id) "
        "VALUES ('draft-1','tenant-a','report-1','fuel',25.5,1700000000000,'Campinas','Posto',NULL)",
      );
      await legacy.close();

      var db = AppDatabase(NativeDatabase(File(path)));
      var rows = await db
          .customSelect(
            "SELECT * FROM expense_items WHERE local_id = 'draft-1'",
          )
          .get();
      expect(rows, hasLength(1), reason: 'o rascunho v19 não pode se perder');
      await db.customUpdate(
        "UPDATE expense_items SET vehicle_id = 'vehicle-1', "
        "fuel_liters = '20.500', odometer_km = '12345.6', "
        "damage_description = 'sem dano' WHERE local_id = 'draft-1'",
      );
      await db.close();

      db = AppDatabase(NativeDatabase(File(path)));
      addTearDown(db.close);
      rows = await db
          .customSelect(
            "SELECT * FROM expense_items WHERE local_id = 'draft-1'",
          )
          .get();
      expect(rows.single.read<String>('vehicle_id'), 'vehicle-1');
      expect(rows.single.read<String>('fuel_liters'), '20.500');
      expect(rows.single.read<String>('odometer_km'), '12345.6');
      expect(rows.single.read<String>('damage_description'), 'sem dano');
    },
  );
}

class _LegacyExpenseDb extends drift.GeneratedDatabase {
  _LegacyExpenseDb(super.e);

  @override
  int get schemaVersion => 19;

  @override
  Iterable<drift.TableInfo<drift.Table, dynamic>> get allTables => const [];

  @override
  drift.MigrationStrategy get migration => drift.MigrationStrategy(
    onCreate: (m) => m.database.customStatement('''
CREATE TABLE expense_items (
  local_id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  report_local_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  amount REAL NOT NULL,
  date INTEGER NOT NULL,
  city TEXT,
  vendor_name TEXT,
  server_id TEXT
)'''),
  );
}

class _ReceiptApi implements ExpenseReceiptUploadApi {
  _ReceiptApi(this.results);

  final List<Object> results;

  @override
  Future<ExpenseReceiptUploadResponse> upload(
    ExpenseReceiptUploadRequest request,
  ) async {
    final result = results.removeAt(0);
    if (result is ExpenseReceiptUploadResponse) return result;
    throw result;
  }
}

Future<
  ({
    InMemorySyncQueueRepository queue,
    LocalExpenseRepository repository,
    InMemoryEvidenceBlobStore blobStore,
    SyncAction action,
    String blobRef,
  })
>
_receiptScenario() async {
  final queue = InMemorySyncQueueRepository();
  final blobStore = InMemoryEvidenceBlobStore();
  final repository = LocalExpenseRepository(
    session: devBootstrapSession,
    syncQueue: queue,
    actionFactory: SyncActionFactory(),
    localStore: InMemoryExpenseLocalStore(),
    blobStore: blobStore,
  );
  final report = await repository.createReport(
    title: 'RDV dano',
    advanceAmount: 0,
  );
  final item = await repository.addItem(
    reportId: report.report.localId,
    categoryId: 'damage',
    amount: 125.5,
    city: 'Campinas',
    vendorName: 'Oficina',
  );
  final itemId = item.report.items.last.localId;
  final action = await repository.attachReceiptPlaceholder(
    reportLocalId: report.report.localId,
    itemLocalId: itemId,
    fileName: 'comprovante.jpg',
    bytes: Uint8List.fromList(List<int>.filled(16, 7)),
    sha256: 'a' * 64,
  );
  await repository.markReportSynced(report.report.localId, 'report-server');
  await repository.markItemSynced(report.report.localId, itemId, 'item-server');
  final receipt = repository
      .receiptsForItem(report.report.localId, itemId)
      .single;
  return (
    queue: queue,
    repository: repository,
    blobStore: blobStore,
    action: action!,
    blobRef: receipt.localReference!,
  );
}
