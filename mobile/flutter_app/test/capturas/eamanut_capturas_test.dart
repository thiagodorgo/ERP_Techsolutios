import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_run_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/collection_instruments_card.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/new_expense_item_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'captura_helper.dart';

Widget captureApp(AppThemeMode theme, String path, Widget screen) {
  final router = GoRouter(
    initialLocation: path,
    routes: [
      GoRoute(path: '/', builder: (_, _) => const SizedBox.shrink()),
      GoRoute(path: path, builder: (_, _) => screen),
    ],
  );
  addTearDown(router.dispose);
  return RepaintBoundary(
    key: capturaKey,
    child: MaterialApp.router(
      theme: temaDe(theme),
      debugShowCheckedModeBanner: false,
      routerConfig: router,
    ),
  );
}

void main() {
  test(
    'a coleta guarda as duas leituras e as chaves na fila ao reabrir o armazenamento',
    () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final local = DriftChecklistLocalStore(db);
      final queue = PersistentSyncQueueRepository(DriftSyncActionStore(db));
      final draft = guinchoColeta(n: 0, done: false);
      await local.saveRun(draft);
      final repo = ChecklistRepository(
        session: guinchoSession(),
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: local,
        remoteApi: GuinchoRemoteApi(GuinchoRemote.offline),
      );
      for (final answer in [
        MobileChecklistAnswer(
          fieldId: 'collection-odometer',
          numberValue: 58421,
          answeredAt: DateTime.utc(2026, 12, 30),
        ),
        MobileChecklistAnswer(
          fieldId: 'collection-fuel-level',
          choiceValue: 'quarter',
          answeredAt: DateTime.utc(2026, 12, 30),
        ),
      ]) {
        await repo.saveAnswer(runId: draft.localId, answer: answer);
      }
      final first = await queue.actionsForTenant(aparTenant);
      final reopened = await DriftChecklistLocalStore(
        db,
      ).loadRun(draft.localId);
      expect(reopened?.answers['collection-odometer']?.numberValue, 58421);
      expect(
        reopened?.answers['collection-fuel-level']?.choiceValue,
        'quarter',
      );
      final second = await PersistentSyncQueueRepository(
        DriftSyncActionStore(db),
      ).actionsForTenant(aparTenant);
      expect(second.map((action) => action.type), [
        ChecklistSyncActionTypes.answerUpsert,
        ChecklistSyncActionTypes.answerUpsert,
      ]);
      expect(
        second.map((action) => action.clientActionId),
        first.map((action) => action.clientActionId),
      );
      final payloads = {
        for (final action in second) action.payload['field_id']: action.payload,
      };
      expect(payloads['collection-odometer']?['number_value'], 58421);
      expect(payloads['collection-fuel-level']?['choice_value'], 'quarter');
    },
  );
  testWidgets(
    'a coleta reutiliza o campo do modelo e mantém as leituras opcionais',
    (t) async {
      fixarTela(t, const Size(390, 812));
      const schema = MobileChecklistSchema(
        id: 'schema',
        checklistId: 'coleta',
        version: '1',
        title: 'Coleta',
        fields: [
          MobileChecklistField(
            id: 'km-do-modelo',
            type: MobileChecklistFieldType.number,
            label: 'Hodômetro (km)',
            required: true,
            order: 0,
          ),
          MobileChecklistField(
            id: 'combustivel-do-modelo',
            type: MobileChecklistFieldType.singleChoice,
            label: 'Combustível',
            required: true,
            order: 1,
            options: [MobileChecklistFieldOption(value: '1/4', label: '1/4')],
          ),
        ],
      );
      final adjusted = optionalCollectionInstruments(schema);
      expect(adjusted.requiredFields, isEmpty);
      final answers = <MobileChecklistAnswer>[];
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: CollectionInstrumentsCard(
              fields: adjusted.fields,
              answers: const {},
              onAnswer: answers.add,
            ),
          ),
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(
              context,
            ).copyWith(textScaler: const TextScaler.linear(2)),
            child: child!,
          ),
        ),
      );
      expect(find.byType(TextFormField), findsOneWidget);
      expect(find.text('Não informado'), findsWidgets);
      expect(find.byType(ChoiceChip), findsNWidgets(5));
      await t.enterText(find.byType(TextFormField), '58421');
      await t.tap(find.text('1/4'));
      expect(answers.map((answer) => answer.fieldId), [
        'km-do-modelo',
        'combustivel-do-modelo',
      ]);
      expect(answers.first.numberValue, 58421);
      expect(answers.last.choiceValue, '1/4');
      expect(t.takeException(), isNull);
    },
  );

  if (capturasDir == null) return;
  setUpAll(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });

  for (final theme in AppThemeMode.values) {
    testWidgets('captura manutenção ${theme.name}', (t) async {
      fixarTela(t, const Size(390, 812));
      final repo = LocalExpenseRepository(
        session: devBootstrapSession,
        syncQueue: InMemorySyncQueueRepository(),
        actionFactory: SyncActionFactory(),
        localStore: InMemoryExpenseLocalStore(),
      );
      final report = (await repo.createReport(
        title: 'Despesas da viagem',
        advanceAmount: 0,
      )).report;
      await t.pumpWidget(
        ProviderScope(
          overrides: [expenseRepositoryProvider.overrideWithValue(repo)],
          child: captureApp(
            theme,
            '/expenses/${report.localId}/items/new',
            NewExpenseItemScreen(reportId: report.localId),
          ),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.text('Combustível'));
      await t.pumpAndSettle();
      await t.tap(find.text('Manutenção').last);
      await t.pumpAndSettle();
      await t.enterText(find.widgetWithText(TextField, 'Valor'), '124,25');
      await t.enterText(
        find.widgetWithText(TextFormField, 'Odômetro (km)'),
        '58421',
      );
      await t.enterText(
        find.widgetWithText(TextFormField, 'O que foi feito?'),
        'Conserto de pneu',
      );
      FocusManager.instance.primaryFocus?.unfocus();
      await t.pumpAndSettle();
      await capturar(
        t,
        'eamanut-2812-manutencao-${theme.name}-390',
        pixelRatio: 1,
      );
      await t.ensureVisible(find.text('Adicionar comprovante'));
      await t.pumpAndSettle();
      await capturar(
        t,
        'eamanut-2812-comprovante-${theme.name}-390',
        pixelRatio: 1,
      );
    });

    testWidgets('captura coleta ${theme.name}', (t) async {
      fixarTela(t, const Size(390, 812));
      final store = InMemoryChecklistLocalStore(schemas: const [guinchoSchema]);
      await store.saveRun(guinchoColeta(n: 0, done: false));
      final repo = GuinchoChecklistRepository(
        localStore: store,
        remoteApi: GuinchoRemoteApi(GuinchoRemote.offline),
      );
      final workOrders = WorkOrderRepository(
        session: guinchoSession(),
        syncQueue: InMemorySyncQueueRepository(),
        actionFactory: SyncActionFactory(),
        localStore: InMemoryWorkOrderLocalStore([guinchoOrder()]),
      );
      await workOrders.load();
      await t.pumpWidget(
        ProviderScope(
          overrides: [
            checklistRepositoryProvider.overrideWithValue(repo),
            workOrderRepositoryProvider.overrideWithValue(workOrders),
          ],
          child: captureApp(
            theme,
            '/checklists/modelo/run',
            const ChecklistRunScreen(
              checklistId: guinchoCl,
              workOrderId: guinchoWo,
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      await t.enterText(
        find.widgetWithText(TextFormField, 'Km no hodômetro'),
        '58421',
      );
      FocusManager.instance.primaryFocus?.unfocus();
      await t.pumpAndSettle();
      await t.tap(find.text('1/4'));
      await t.pumpAndSettle();
      await capturar(t, 'eamanut-2812-coleta-${theme.name}-390', pixelRatio: 1);
    });
  }
}
