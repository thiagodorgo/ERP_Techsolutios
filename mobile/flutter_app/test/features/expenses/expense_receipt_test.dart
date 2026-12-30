import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'dart:convert';
import 'dart:io';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/diagnostics/diagnostics_screen.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/revisar_leitura_recibo_tela.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/domain/expense_models.dart';
import 'package:erp_techsolutions_mobile/features/expenses/services/expense_policy_evaluator.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/expense_item_receipts_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

void main() {
  // ── 1 ──────────────────────────────────────────────────────────────────────
  test(
    'attachReceiptPlaceholder creates receipt with localId captureSource uploadStatus and createdAt',
    () async {
      final repo = _buildRepo();
      final created = await repo.createReport(
        title: 'Prestação de Contas recibo',
        advanceAmount: 0,
      );
      final itemResult = await repo.addItem(
        reportId: created.report.localId,
        categoryId: 'meal',
        amount: 30,
        city: 'SP',
        vendorName: 'Loja',
      );
      final itemLocalId = itemResult.report.items.first.localId;

      await repo.attachReceiptPlaceholder(
        reportLocalId: created.report.localId,
        itemLocalId: itemLocalId,
        fileName: 'nota_refeicao.jpg',
      );

      final receipts = repo.receiptsForItem(
        created.report.localId,
        itemLocalId,
      );
      expect(receipts, hasLength(1));

      final receipt = receipts.first;
      expect(receipt.localId, isNotEmpty);
      expect(receipt.captureSource, ReceiptCaptureSource.manualPlaceholder);
      expect(receipt.uploadStatus, ReceiptUploadStatus.local);
      expect(receipt.createdAt, isNotNull);
      expect(receipt.fileName, 'nota_refeicao.jpg');
      expect(receipt.reportLocalId, created.report.localId);
      expect(receipt.itemLocalId, itemLocalId);
    },
  );

  test('missing receipt status update is a no-op', () async {
    final repo = _buildRepo();
    final created = await repo.createReport(
      title: 'Prestação de Contas no-op',
      advanceAmount: 0,
    );
    await repo.addItem(
      reportId: created.report.localId,
      categoryId: 'meal',
      amount: 30,
      city: 'SP',
      vendorName: 'Loja',
    );

    final before = repo.findReport(created.report.localId);

    await repo.markReceiptUploadPending(
      created.report.localId,
      'receipt-local-missing',
    );

    expect(repo.findReport(created.report.localId), before);
  });

  // ── 2 ──────────────────────────────────────────────────────────────────────
  test('receipt persists across local store reload', () async {
    final dir = await Directory.systemTemp.createTemp('erp-receipt-persist-');
    addTearDown(() => dir.delete(recursive: true));

    final reportFile = File('${dir.path}/reports.json');
    final syncFile = File('${dir.path}/sync.json');

    final repo = _buildFileRepo(reportFile, syncFile);
    final created = await repo.createReport(
      title: 'Prestação de Contas persist',
      advanceAmount: 0,
    );
    final itemResult = await repo.addItem(
      reportId: created.report.localId,
      categoryId: 'fuel',
      amount: 50,
      city: 'RJ',
      vendorName: 'Posto',
    );

    await repo.attachReceiptPlaceholder(
      reportLocalId: created.report.localId,
      itemLocalId: itemResult.report.items.first.localId,
      fileName: 'cupom_combustivel.jpg',
    );

    final reloaded = _buildFileRepo(reportFile, syncFile);
    await reloaded.load(seedIfEmpty: false);

    final item = reloaded.findReport(created.report.localId)!.items.first;
    expect(item.receipts, hasLength(1));
    expect(item.receipts.first.fileName, 'cupom_combustivel.jpg');
    expect(
      item.receipts.first.captureSource,
      ReceiptCaptureSource.manualPlaceholder,
    );
    expect(item.receipts.first.createdAt, isNotNull);
  });

  // ── 3 ──────────────────────────────────────────────────────────────────────
  test(
    'attachReceiptPlaceholder keeps receipt local and does not enqueue a sync action',
    () async {
      final syncQueue = InMemorySyncQueueRepository();
      final repo = _buildRepo(syncQueue: syncQueue);

      final created = await repo.createReport(
        title: 'Prestação de Contas sync',
        advanceAmount: 0,
      );
      final itemResult = await repo.addItem(
        reportId: created.report.localId,
        categoryId: 'meal',
        amount: 25,
        city: 'BH',
        vendorName: 'Restaurante',
      );

      final result = await repo.attachReceiptPlaceholder(
        reportLocalId: created.report.localId,
        itemLocalId: itemResult.report.items.first.localId,
      );

      expect(result, isNull);

      final queued = await syncQueue.actionsForTenant('tenant-demo');
      final receiptActions = queued
          .where((a) => a.type == ExpenseSyncActionTypes.receiptAttach)
          .toList();
      expect(receiptActions, isEmpty);
    },
  );

  // ── 4 ──────────────────────────────────────────────────────────────────────
  test(
    'comprovante fica no aparelho: recebido salvo local sem payload de sync',
    () async {
      final repo = _buildRepo();
      final created = await repo.createReport(
        title: 'Prestação de Contas seguro',
        advanceAmount: 0,
      );
      final itemResult = await repo.addItem(
        reportId: created.report.localId,
        categoryId: 'meal',
        amount: 40,
        city: 'Curitiba',
        vendorName: 'Lanchonete',
      );

      await repo.attachReceiptPlaceholder(
        reportLocalId: created.report.localId,
        itemLocalId: itemResult.report.items.first.localId,
        fileName: 'nota.jpg',
      );

      final report = repo.findReport(created.report.localId)!;
      final receipt = report.items.first.receipts.single;

      expect(receipt.uploadStatus, ReceiptUploadStatus.local);
      expect(receipt.serverId, isNull);
      expect(receipt.fileName, 'nota.jpg');
      expect(receipt.reportLocalId, created.report.localId);
      expect(receipt.itemLocalId, itemResult.report.items.first.localId);
    },
  );

  // ── 5 ──────────────────────────────────────────────────────────────────────
  test(
    'policy blocks submit when receipt required but item has no receipt',
    () {
      const policy = ExpensePolicy(
        tenantId: 'tenant-a',
        version: 'v1',
        categoryLimits: {},
        receiptRequiredCategories: {'fuel'},
      );
      final report = ExpenseReport(
        localId: 'PC-1',
        tenantId: 'tenant-a',
        employeeId: 'employee-1',
        policyVersion: 'v1',
        status: ExpenseReportStatus.draft,
        items: [
          ExpenseItem(
            localId: 'item-1',
            tenantId: 'tenant-a',
            categoryId: 'fuel',
            amount: 80,
            date: DateTime.utc(2026, 6, 11),
          ),
        ],
      );

      final violations = const ExpensePolicyEvaluator().evaluate(
        report: report,
        policy: policy,
      );

      expect(
        violations.any(
          (v) =>
              v.code == 'receipt_required' &&
              v.severity == PolicyViolationSeverity.blocking,
        ),
        isTrue,
      );
    },
  );

  // ── 6 ──────────────────────────────────────────────────────────────────────
  test(
    'policy allows submit after receipt placeholder attached to required category item',
    () async {
      final repo = _buildRepo();
      final created = await repo.createReport(
        title: 'Prestação de Contas fuel',
        advanceAmount: 0,
      );
      final itemResult = await repo.addItem(
        reportId: created.report.localId,
        categoryId: 'fuel',
        amount: 80,
        city: 'SP',
        vendorName: 'Posto',
      );

      await repo.attachReceiptPlaceholder(
        reportLocalId: created.report.localId,
        itemLocalId: itemResult.report.items.first.localId,
      );

      final report = repo.findReport(created.report.localId)!;
      const policy = ExpensePolicy(
        tenantId: 'tenant-demo',
        version: 'v1',
        categoryLimits: {},
        receiptRequiredCategories: {'fuel'},
      );

      final violations = const ExpensePolicyEvaluator().evaluate(
        report: report,
        policy: policy,
      );

      expect(
        violations.where((v) => v.code == 'receipt_required'),
        isEmpty,
        reason: 'receipt placeholder should satisfy receipt_required',
      );
    },
  );

  // ── 7 ──────────────────────────────────────────────────────────────────────
  testWidgets('MB-4h: comprovante abre revisão e mantém o mesmo arquivo e fila', (
    tester,
  ) async {
    final db = AppDatabase.openInMemory();
    addTearDown(db.close);
    final blobs = InMemoryEvidenceBlobStore();
    final fotoRef = await blobs.save(
      base64Decode(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      ),
      contentType: 'image/png',
    );
    final receipt = Receipt(
      localId: 'receipt-t1',
      tenantId: 'tenant-demo',
      reportLocalId: 'report-r1',
      itemLocalId: 'item-i1',
      fileName: 'nota_fiscal_widget.jpg',
      mimeType: 'image/png',
      localReference: fotoRef,
      sizeBytes: 2048,
      captureSource: ReceiptCaptureSource.camera,
      uploadStatus: ReceiptUploadStatus.local,
      createdAt: _kDate,
    );

    final store = InMemoryExpenseLocalStore([
      ExpenseReport(
        localId: 'report-r1',
        tenantId: 'tenant-demo',
        employeeId: 'employee-1',
        policyVersion: 'v1',
        status: ExpenseReportStatus.syncPending,
        items: [
          ExpenseItem(
            localId: 'item-i1',
            tenantId: 'tenant-demo',
            categoryId: 'meal',
            amount: 50,
            date: _kDate,
            receipts: [receipt],
          ),
        ],
      ),
    ]);

    final router = GoRouter(
      initialLocation: '/expenses/report-r1/items/item-i1/receipts',
      routes: [
        GoRoute(
          path: '/expenses/:reportId/items/:itemId/receipts',
          builder: (context, state) => ExpenseItemReceiptsScreen(
            reportId: state.pathParameters['reportId']!,
            itemId: state.pathParameters['itemId']!,
          ),
        ),
      ],
    );

    final sync = InMemorySyncActionStore([
      SyncActionFactory().create(
        tenantId: 'tenant-demo',
        type: ExpenseSyncActionTypes.receiptAttach,
        payload: {
          'report_local_id': receipt.reportLocalId,
          'item_local_id': receipt.itemLocalId,
          'receipt_local_id': receipt.localId,
          'file_name': receipt.fileName,
          'mime_type': receipt.mimeType,
          'size_bytes': receipt.sizeBytes,
        },
      ),
    ]);
    final repo = LocalExpenseRepository(
      session: _session(),
      syncQueue: PersistentSyncQueueRepository(sync),
      actionFactory: SyncActionFactory(),
      localStore: store,
    );
    addTearDown(repo.dispose);
    addTearDown(router.dispose);
    Widget app({required bool podeRevisar}) => ProviderScope(
      key: ValueKey(podeRevisar),
      overrides: [
        appDatabaseProvider.overrideWithValue(db),
        expenseRepositoryProvider.overrideWithValue(repo),
        evidenceBlobStoreProvider.overrideWithValue(blobs),
        bootstrapSessionProvider.overrideWith(
          (_) async => _session(podeAnexar: podeRevisar),
        ),
      ],
      child: MaterialApp.router(routerConfig: router),
    );
    await tester.pumpWidget(app(podeRevisar: false));
    await tester.pumpAndSettle();
    expect(find.text('nota_fiscal_widget.jpg'), findsOneWidget);
    expect(find.text('Revisar comprovante'), findsNothing);
    expect(find.text('Adicionar comprovante'), findsNothing);

    await tester.pumpWidget(app(podeRevisar: true));
    await tester.pumpAndSettle();
    expect(find.text('nota_fiscal_widget.jpg'), findsOneWidget);
    expect(find.text('Local'), findsOneWidget);
    expect(find.text('Revisar comprovante'), findsOneWidget);
    expect(find.text('Adicionar comprovante'), findsOneWidget);
    final filaAntes = await sync.load();
    await tester.tap(find.text('Revisar comprovante'));
    await tester.pumpAndSettle();
    final tela = find.byType(RevisarLeituraReciboTela);
    expect(tela, findsOneWidget);
    expect(
      tester.widget<RevisarLeituraReciboTela>(tela).foto,
      isA<MemoryImage>(),
    );
    for (final (key, value) in [
      ('valor', '84,90'),
      ('data', '29/12/2026'),
      ('estabelecimento', 'Posto Central'),
    ]) {
      final field = find.byKey(Key('recibo-$key'));
      await tester.ensureVisible(field);
      await tester.enterText(field, value);
    }
    await tester.pump();
    Navigator.of(tester.element(tela)).pop();
    await tester.pumpAndSettle();
    expect(
      repo.receiptsForItem('report-r1', 'item-i1').single.userReviewedFields,
      isNull,
    );
    expect(await sync.load(), filaAntes);
    await tester.tap(find.text('Revisar comprovante'));
    await tester.pumpAndSettle();
    expect(find.text('84,90'), findsOneWidget);
    expect(find.text('29/12/2026'), findsOneWidget);
    expect(find.text('Posto Central'), findsOneWidget);
    await tester.ensureVisible(find.text('Concluir'));
    await tester.tap(find.text('Concluir'));
    await tester.pumpAndSettle();

    final salvo = repo.receiptsForItem('report-r1', 'item-i1').single;
    expect(salvo.localId, receipt.localId);
    expect(salvo.fileName, receipt.fileName);
    expect(salvo.localReference, fotoRef);
    expect(salvo.uploadStatus, receipt.uploadStatus);
    expect(salvo.userReviewedFields, {
      'amount': '84,90',
      'date': '29/12/2026',
      'vendor_name': 'Posto Central',
    });
    expect(await sync.load(), filaAntes);

    await tester.tap(find.text('Revisar comprovante'));
    await tester.pumpAndSettle();
    expect(find.text('84,90'), findsOneWidget);
    expect(find.text('29/12/2026'), findsOneWidget);
    expect(find.text('Posto Central'), findsOneWidget);
  });

  // ── 8 ──────────────────────────────────────────────────────────────────────
  testWidgets(
    'diagnostics screen does not render raw payload of expense_receipt.attach action',
    (tester) async {
      const privatePayloadValue =
          '/data/user/0/com.example.app/private-token-xyz';

      final syncStore = InMemorySyncActionStore([
        SyncAction(
          clientActionId: 'receipt-diag-01',
          tenantId: 'tenant-demo',
          type: ExpenseSyncActionTypes.receiptAttach,
          payload: const {
            'tenant_id': 'tenant-demo',
            'receipt_local_id': 'receipt-r1',
            'file_name': 'nota.jpg',
            'private_path': privatePayloadValue,
          },
          status: SyncStatus.pending,
          createdAt: _kDate,
        ),
      ]);

      final router = GoRouter(
        initialLocation: '/diagnostics',
        routes: [
          GoRoute(
            path: '/diagnostics',
            builder: (context, state) => const DiagnosticsScreen(),
          ),
        ],
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            syncActionStoreProvider.overrideWithValue(syncStore),
            expenseLocalStoreProvider.overrideWithValue(
              InMemoryExpenseLocalStore(),
            ),
          ],
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.pumpAndSettle();

      expect(
        find.textContaining(privatePayloadValue),
        findsNothing,
        reason: 'DiagnosticsScreen must not render raw payload values',
      );
    },
  );
}

// ── helpers ──────────────────────────────────────────────────────────────────

final _kDate = DateTime.utc(2026, 6, 11);

BootstrapSession _session({bool podeAnexar = true}) {
  return BootstrapSession(
    activeTenant: const TenantContext(
      tenantId: 'tenant-demo',
      displayName: 'Tenant Demo',
    ),
    user: const AuthenticatedUser(
      userId: 'employee-1',
      email: 'tecnico@demo.com',
      tenantRole: 'field_technician',
      tenantRoles: ['field_technician'],
      scope: 'tenant',
    ),
    enabledModules: [],
    permissions: PermissionSet({
      'expense_report:create',
      'expense_report:read',
      'expense_report:update',
      'expense_report:submit',
      if (podeAnexar) 'expense_receipt:attach',
    }),
    expensePolicy: const ExpensePolicySnapshot(
      version: 'v1',
      categoryLimits: {'fuel': 150, 'meal': 80},
      receiptRequiredCategories: {'fuel'},
    ),
  );
}

LocalExpenseRepository _buildRepo({SyncQueueRepository? syncQueue}) {
  return LocalExpenseRepository(
    session: _session(),
    syncQueue: syncQueue ?? InMemorySyncQueueRepository(),
    actionFactory: SyncActionFactory(),
    localStore: InMemoryExpenseLocalStore(),
  );
}

LocalExpenseRepository _buildFileRepo(File reportFile, File syncFile) {
  return LocalExpenseRepository(
    session: _session(),
    syncQueue: PersistentSyncQueueRepository(
      JsonFileSyncActionStore.file(syncFile),
    ),
    actionFactory: SyncActionFactory(),
    localStore: JsonFileExpenseLocalStore.file(reportFile),
  );
}
