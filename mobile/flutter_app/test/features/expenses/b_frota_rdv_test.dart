import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:drift/drift.dart' as drift;
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_expense_local_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/expense_receipt_sync.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/domain/expense_models.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
    'manutenção preserva comprovante, descrição e observação no envio offline',
    () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final blobs = InMemoryEvidenceBlobStore();
      final store = DriftExpenseLocalStore(db);
      final queue = PersistentSyncQueueRepository(DriftSyncActionStore(db));
      LocalExpenseRepository open() => LocalExpenseRepository(
        session: devBootstrapSession,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: store,
        blobStore: blobs,
      );
      final first = open();
      final report = (await first.createReport(
        title: 'Despesas',
        advanceAmount: 0,
      )).report;
      final picked = (await _FakePicker().pickImage(
        EvidenceCaptureSource.camera,
      ))!;
      await first.saveMaintenanceReceipt(report.localId, picked);

      final reopened = open();
      final receipt = await reopened.loadMaintenanceReceipt(report.localId);
      expect(receipt?.bytes, picked.bytes);
      expect(await reopened.loadDamageEvidence(report.localId), isEmpty);
      await expectLater(
        reopened.addItem(
          reportId: report.localId,
          categoryId: 'maintenance',
          amount: 12.345,
          city: 'Campinas',
          vendorName: '',
          maintenanceDescription: 'Conserto de pneu',
          maintenanceReceipt: receipt,
        ),
        throwsA(
          predicate<Object>(
            (error) => error.toString().contains('centavos inteiros'),
          ),
        ),
      );
      expect(reopened.findReport(report.localId)?.items, isEmpty);
      expect(
        (await queue.actionsForTenant(
          report.tenantId,
        )).map((action) => action.type),
        [ExpenseSyncActionTypes.reportCreate],
      );
      expect(
        (await reopened.loadMaintenanceReceipt(report.localId))?.bytes,
        picked.bytes,
      );
      final added = await reopened.addItem(
        reportId: report.localId,
        categoryId: 'maintenance',
        amount: 124.25,
        city: 'Campinas',
        vendorName: '',
        odometerKm: '58421',
        maintenanceDescription: 'Conserto de pneu',
        notes: 'Serviço feito no local.',
        maintenanceReceipt: receipt,
      );

      expect(await open().loadMaintenanceReceipt(report.localId), isNull);
      final saved = (await store.loadReports())
          .singleWhere((entry) => entry.localId == report.localId)
          .items
          .single;
      expect(saved.maintenanceDescription, 'Conserto de pneu');
      expect(saved.odometerKm, '58421');
      expect(saved.receipts.single.sha256Hash, picked.sha256);
      final actions = await PersistentSyncQueueRepository(
        DriftSyncActionStore(db),
      ).actionsForTenant(report.tenantId);
      final create = actions.singleWhere(
        (action) => action.type == ExpenseSyncActionTypes.itemCreate,
      );
      final upload = actions.singleWhere(
        (action) => action.type == ExpenseSyncActionTypes.receiptAttach,
      );
      expect(create.clientActionId, added.action.clientActionId);
      expect(create.payload['maintenance_description'], 'Conserto de pneu');
      expect(create.payload['notes'], 'Serviço feito no local.');
      expect(upload.payload['item_local_id'], saved.localId);
    },
  );

  test(
    'o total legado passa pela validação antes de gravar e enfileirar',
    () async {
      final store = InMemoryExpenseLocalStore();
      final queue = PersistentSyncQueueRepository(InMemorySyncActionStore());
      LocalExpenseRepository open() => LocalExpenseRepository(
        session: devBootstrapSession,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: store,
      );
      final report = (await open().createReport(
        title: 'Despesas legadas',
        advanceAmount: 0,
      )).report;

      final legacyItem = ExpenseItem(
        localId: 'item-legado-fracionario',
        tenantId: report.tenantId,
        categoryId: 'meal',
        amount: 0.005001,
        date: DateTime.utc(2026, 12, 18),
      );
      final fractionalReport = report.copyWith(items: [legacyItem]);
      await store.saveReports([fractionalReport]);
      Future<ExpenseMutationResult> add() => open().addItem(
        reportId: report.localId,
        categoryId: 'meal',
        amount: 0.20,
        city: 'Campinas',
        vendorName: '',
      );

      await expectLater(
        add(),
        throwsA(
          isA<ExpenseAmountException>().having(
            (error) => error.message,
            'message',
            'O total do relatório deve ter centavos inteiros.',
          ),
        ),
      );
      expect((await store.loadReports()).single.items, [legacyItem]);
      expect(
        (await queue.actionsForTenant(
          report.tenantId,
        )).map((action) => action.type),
        [ExpenseSyncActionTypes.reportCreate],
      );

      final complementaryItem = ExpenseItem(
        localId: 'item-legado-complementar',
        tenantId: report.tenantId,
        categoryId: 'meal',
        amount: 0.194999,
        date: DateTime.utc(2026, 12, 19),
      );
      await store.saveReports([
        report.copyWith(items: [legacyItem, complementaryItem]),
      ]);
      final accepted = await add();
      expect(accepted.report.items.map((item) => item.amount), [
        0.005001,
        0.194999,
        0.20,
      ]);
      expect(accepted.action.payload['amount'], 0.20);
    },
  );

  testWidgets('reabrir o formulário recupera as duas evidências do dano', (
    tester,
  ) async {
    final store = InMemoryExpenseLocalStore();
    Future<void> open() async {
      appRouter.go('/expenses/PC-local-1/items/new');
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            expenseLocalStoreProvider.overrideWithValue(store),
            syncActionStoreProvider.overrideWithValue(
              InMemorySyncActionStore(),
            ),
            evidencePickerProvider.overrideWithValue(_FakePicker()),
          ],
          child: MaterialApp.router(routerConfig: appRouter),
        ),
      );
      await tester.pumpAndSettle();
    }

    await open();
    await tester.tap(find.text('Combustível'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Dano').last);
    await tester.pumpAndSettle();
    for (final label in ['Adicionar foto', 'Adicionar comprovante']) {
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Câmera'));
      await tester.pumpAndSettle();
    }
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpAndSettle();
    await open();
    expect(find.text('Foto adicionada'), findsOneWidget);
    expect(find.text('Comprovante adicionado'), findsOneWidget);
  });

  test(
    'dano confirma item e anexos juntos e retém o rascunho na falha',
    () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final queue = PersistentSyncQueueRepository(DriftSyncActionStore(db));
      final blobs = InMemoryEvidenceBlobStore();
      LocalExpenseRepository open() => LocalExpenseRepository(
        session: devBootstrapSession,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: DriftExpenseLocalStore(db),
        blobStore: blobs,
      );
      final first = open();
      final report = (await first.createReport(
        title: 'Dano',
        advanceAmount: 0,
      )).report;
      final photo = (await _FakePicker().pickImage(
        EvidenceCaptureSource.camera,
      ))!;
      final receipt = (await _FakePicker().pickImage(
        EvidenceCaptureSource.gallery,
      ))!;
      expect(photo.bytes, isNot(equals(receipt.bytes)));
      await first.saveDamageEvidence(
        report.localId,
        DamageEvidenceSlot.photo,
        photo,
      );
      await first.saveDamageEvidence(
        report.localId,
        DamageEvidenceSlot.receipt,
        receipt,
      );
      final reopened = open();
      final draft = await reopened.loadDamageEvidence(report.localId);
      expect(draft[DamageEvidenceSlot.photo]?.bytes, photo.bytes);
      expect(draft[DamageEvidenceSlot.receipt]?.bytes, receipt.bytes);
      expect(
        draft[DamageEvidenceSlot.receipt]?.captureSource,
        EvidenceCaptureSource.gallery,
      );
      expect(await reopened.loadDamageEvidence('outra-prestacao'), isEmpty);
      final scope = reopened.damageDraftScope(report.localId);
      expect(
        await DriftExpenseLocalStore(
          db,
        ).loadDamageEvidence((scope.$1, 'outra-pessoa', scope.$3)),
        isEmpty,
      );

      Future<ExpenseMutationResult> confirm() => reopened.addItem(
        reportId: report.localId,
        categoryId: 'damage',
        amount: 125.5,
        city: 'Campinas',
        vendorName: 'Oficina',
        damageDescription: 'Retrovisor',
        damageEvidence: draft,
      );
      await db.customStatement('''
      CREATE TRIGGER reject_receipt BEFORE INSERT ON sync_actions
      WHEN NEW.type = '${ExpenseSyncActionTypes.receiptAttach}'
      BEGIN SELECT RAISE(ABORT, 'prova de rollback'); END
    ''');
      await expectLater(confirm(), throwsA(anything));
      expect((await open().loadDamageEvidence(report.localId)).length, 2);
      expect(
        (await DriftExpenseLocalStore(db).loadReports())
            .singleWhere((item) => item.localId == report.localId)
            .items,
        isEmpty,
      );
      expect(
        (await queue.actionsForTenant(report.tenantId)).map((a) => a.type),
        isNot(contains(ExpenseSyncActionTypes.itemCreate)),
      );
      await db.customStatement('DROP TRIGGER reject_receipt');
      final result = await confirm();
      expect(await open().loadDamageEvidence(report.localId), isEmpty);
      final receipts = result.report.items.single.receipts;
      expect(receipts.length, 2);
      final evidenceByHash = {photo.sha256: photo, receipt.sha256: receipt};
      expect(receipts.map((entry) => entry.sha256Hash), [
        photo.sha256,
        receipt.sha256,
      ]);
      for (final attachment in receipts) {
        final bytes = await blobs.load(attachment.localReference!);
        expect(bytes, evidenceByHash[attachment.sha256Hash]!.bytes);
      }
      expect(
        (await queue.actionsForTenant(
          report.tenantId,
        )).skip(1).map((a) => a.type),
        [
          ExpenseSyncActionTypes.itemCreate,
          ExpenseSyncActionTypes.receiptAttach,
          ExpenseSyncActionTypes.receiptAttach,
        ],
      );
    },
  );

  testWidgets(
    '[CA-01] catálogo RDV inclui manutenção, acentos e dano exige foto e comprovante',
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
      expect(find.text('Manutenção'), findsOneWidget);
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

  // A-970-04 (conferência conf-966-970-1040) — falta UMA das duas evidências: o dano não sai, e o rascunho fica.
  for (final only in const ['foto', 'comprovante']) {
    testWidgets(
      '[CA-01] dano com só $only (falta a outra evidência) não envia e o rascunho fica (A-970-04)',
      (tester) async {
        final store = InMemoryExpenseLocalStore();
        appRouter.go('/expenses/PC-local-1/items/new');
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              expenseLocalStoreProvider.overrideWithValue(store),
              syncActionStoreProvider.overrideWithValue(
                InMemorySyncActionStore(),
              ),
              evidencePickerProvider.overrideWithValue(_FakePicker()),
            ],
            child: MaterialApp.router(routerConfig: appRouter),
          ),
        );
        await tester.pumpAndSettle();

        await tester.tap(find.text('Combustível'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Dano').last);
        await tester.pumpAndSettle();

        await tester.enterText(
          find.widgetWithText(TextFormField, 'Descrição do dano'),
          'Retrovisor quebrado',
        );
        await tester.enterText(
          find.widgetWithText(TextField, 'Valor'),
          '125,50',
        );
        await tester.tap(
          find.text(
            only == 'foto' ? 'Adicionar foto' : 'Adicionar comprovante',
          ),
        );
        await tester.pumpAndSettle();
        await tester.tap(find.text('Câmera'));
        await tester.pumpAndSettle();
        expect(
          find.text(
            only == 'foto' ? 'Foto adicionada' : 'Comprovante adicionado',
          ),
          findsOneWidget,
          reason: 'a evidência escolhida entrou no rascunho',
        );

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
          reason: 'só $only não basta: o dano exige foto E comprovante',
        );
        expect(
          find.text('Salvar gasto'),
          findsOneWidget,
          reason: 'o rascunho permanece na tela',
        );
        final saved = await store.loadReports();
        expect(
          saved.expand((report) => report.items),
          isEmpty,
          reason: 'nenhum gasto de dano gravado sem as duas evidências',
        );
      },
    );
  }

  // A-970-03 (conferência conf-966-970-1040) — os campos de Frota do rascunho atravessam o store Drift REAL e um
  // repositório NOVO (reinício do app), e seguem no payload da fila.
  test(
    '[CA-01] store Drift lê de volta viatura, litros, odômetro e descrição do dano após reinício (A-970-03)',
    () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final store = DriftExpenseLocalStore(db);
      final queue = InMemorySyncQueueRepository();
      LocalExpenseRepository open() => LocalExpenseRepository(
        session: devBootstrapSession,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: store,
        blobStore: InMemoryEvidenceBlobStore(),
      );
      final first = open();
      final created = await first.createReport(
        title: 'RDV Frota',
        advanceAmount: 0,
      );
      final reportId = created.report.localId;
      await first.addItem(
        reportId: reportId,
        categoryId: 'fuel',
        amount: 50,
        city: 'Campinas',
        vendorName: 'Posto',
        vehicleId: 'veh-1',
        fuelLiters: '20.5',
        odometerKm: '12345',
      );
      await first.addItem(
        reportId: reportId,
        categoryId: 'damage',
        amount: 90,
        city: 'Campinas',
        vendorName: 'Oficina',
        vehicleId: 'veh-2',
        damageDescription: 'Retrovisor',
      );

      final restarted = open();
      await restarted.load();
      final items = restarted.reports
          .firstWhere((report) => report.localId == reportId)
          .items;
      final fuel = items.firstWhere((item) => item.categoryId == 'fuel');
      final damage = items.firstWhere((item) => item.categoryId == 'damage');
      expect(
        [fuel.vehicleId, fuel.fuelLiters, fuel.odometerKm],
        ['veh-1', '20.5', '12345'],
      );
      expect(
        [damage.vehicleId, damage.damageDescription],
        ['veh-2', 'Retrovisor'],
      );
      final payloads = (await queue.actionsForTenant(
        'tenant-demo',
      )).map((action) => action.payload.toString()).join('|');
      expect(payloads, contains('veh-1'));
      expect(payloads, contains('20.5'));
      expect(payloads, contains('Retrovisor'));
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

class _FakePicker implements EvidencePickerService {
  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) async {
    final isCamera = source == EvidenceCaptureSource.camera;
    final bytes = Uint8List.fromList(List<int>.filled(16, isCamera ? 3 : 7));
    return EvidencePickerResult(
      fileName: isCamera ? 'foto-dano.jpg' : 'comprovante.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: bytes.length,
      captureSource: source,
      sha256: sha256.convert(bytes).toString(),
      bytes: bytes,
    );
  }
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
