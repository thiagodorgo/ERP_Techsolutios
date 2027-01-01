import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/domain/expense_models.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/expense_list_screen.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/expense_report_detail_screen.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/expense_submit_screen.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/new_expense_item_screen.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/new_expense_report_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

final _session = devBootstrapSession;
ExpenseReport _report({
  int missing = 0,
  bool above = false,
  bool receipt = true,
}) {
  final tenant = _session.activeTenant.tenantId;
  return ExpenseReport(
    localId: 'pc',
    title: 'Viagem',
    tenantId: tenant,
    employeeId: _session.user.userId,
    policyVersion: _session.expensePolicy.version,
    status: ExpenseReportStatus.draft,
    advance: ExpenseAdvance(tenantId: tenant, amount: 10),
    items: [
      for (var i = 0; i < (missing == 2 ? 2 : 1); i++)
        ExpenseItem(
          localId: 'i$i',
          tenantId: tenant,
          categoryId: 'fuel',
          amount: above
              ? _session.expensePolicy.categoryLimits['fuel']! + 1
              : 20,
          date: DateTime(2026, 11, 21),
          receipts: receipt && missing == 0
              ? [
                  Receipt(
                    localId: 'r$i',
                    tenantId: tenant,
                    captureSource: ReceiptCaptureSource.camera,
                    uploadStatus: ReceiptUploadStatus.pending,
                    createdAt: DateTime(2026, 11, 21),
                  ),
                ]
              : [],
        ),
    ],
  );
}

Future<
  ({
    ProviderContainer container,
    GoRouter router,
    InMemorySyncActionStore queue,
    InMemoryExpenseLocalStore store,
  })
>
_pump(
  WidgetTester tester,
  ExpenseReport report,
  String path, {
  bool offline = false,
  double scale = 1,
}) async {
  tester.view.physicalSize = const Size(390, 812);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final store = InMemoryExpenseLocalStore([report]);
  final queue = InMemorySyncActionStore();
  final container = ProviderContainer(
    overrides: [
      expenseLocalStoreProvider.overrideWithValue(store),
      syncActionStoreProvider.overrideWithValue(queue),
      bootstrapSessionProvider.overrideWith((ref) async => _session),
    ],
  );
  addTearDown(container.dispose);
  if (offline) container.read(networkStatusProvider.notifier).setOffline();
  final router = GoRouter(
    initialLocation: path,
    routes: [
      GoRoute(path: '/expenses', builder: (_, _) => const ExpenseListScreen()),
      GoRoute(
        path: '/expenses/pc/submit',
        builder: (_, _) => const ExpenseSubmitScreen(reportId: 'pc'),
      ),
      GoRoute(
        path: '/expenses/pc/items/new',
        builder: (_, _) => const NewExpenseItemScreen(reportId: 'pc'),
      ),
      GoRoute(
        path: '/expenses/pc/items/:id/receipts',
        builder: (_, state) =>
            Scaffold(body: Text('Item ${state.pathParameters['id']}')),
      ),
      GoRoute(
        path: '/expenses/new',
        builder: (_, _) => const NewExpenseReportScreen(),
      ),
      GoRoute(
        path: '/expenses/:id',
        builder: (_, state) =>
            ExpenseReportDetailScreen(reportId: state.pathParameters['id']!),
      ),
    ],
  );
  addTearDown(router.dispose);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: MaterialApp.router(
        routerConfig: router,
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: TextScaler.linear(scale)),
          child: child!,
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return (container: container, router: router, queue: queue, store: store);
}

void main() {
  for (final receipt in [false, true]) {
    for (final above in [false, true]) {
      testWidgets(
        'L4-05 recibo $receipt limite $above, sem selos positivos ou duplicados',
        (tester) async {
          final report = _report(receipt: receipt, above: above);
          final h = await _pump(tester, report, '/expenses/pc');
          expect(
            find.text('Falta recibo'),
            receipt ? findsNothing : findsOneWidget,
          );
          expect(
            find.text('Acima do limite'),
            above ? findsOneWidget : findsNothing,
          );
          expect(find.text('Recibo pendente'), findsNothing);
          expect(find.text('Recibo obrigatório'), findsNothing);
          expect(find.text('Recibo OK'), findsNothing);
          expect(find.text('Dentro do limite'), findsNothing);
          expect((await h.store.loadReports()).single, report);
        },
      );
    }
  }
  for (final missing in [0, 1, 2]) {
    testWidgets(
      'L4-07 apenas $missing faltas, botão mantém bloqueio e linha abre item',
      (tester) async {
        final h = await _pump(
          tester,
          _report(missing: missing),
          '/expenses/pc/submit',
        );
        expect(find.byType(ListTile), findsNWidgets(missing));
        final button = tester.widget<FilledButton>(
          find.widgetWithText(FilledButton, 'Enviar para aprovação'),
        );
        expect(button.onPressed, missing == 0 ? isNotNull : isNull);
        if (missing > 0) {
          expect(
            find.text('$missing ${missing == 1 ? 'pendência' : 'pendências'}'),
            findsOneWidget,
          );
          await tester.tap(find.byType(ListTile).first);
          await tester.pumpAndSettle();
          expect(
            h.router.routeInformationProvider.value.uri.path,
            '/expenses/pc/items/i0/receipts',
          );
        }
        expect(await h.queue.load(), isEmpty);
      },
    );
  }
  for (final offline in [false, true]) {
    testWidgets('L4-08 envio na fila e volta ao relatório, offline $offline', (
      tester,
    ) async {
      final h = await _pump(
        tester,
        _report(),
        '/expenses/pc/submit',
        offline: offline,
      );
      await tester.tap(find.text('Enviar para aprovação'));
      await tester.pumpAndSettle();
      expect(h.router.routeInformationProvider.value.uri.path, '/expenses/pc');
      expect(
        find.text(
          offline
              ? 'Guardado. Vai quando a internet voltar.'
              : 'Enviado para aprovação',
        ),
        findsOneWidget,
      );
      final actions = await h.queue.load();
      expect(actions, hasLength(1));
      expect(actions.single.type, ExpenseSyncActionTypes.reportSubmit);
      final saved = (await h.store.loadReports()).single;
      expect(saved.status, ExpenseReportStatus.submitted);
      expect(saved.items.single.amount, 20);
      expect(saved.advance!.amount, 10);
    });
  }
  testWidgets('L4-01/03/04 lista sem identidade e com valores e pendência', (
    tester,
  ) async {
    final report = _report(missing: 1);
    final h = await _pump(tester, report, '/expenses');
    expect(find.text('Finanças'), findsWidgets);
    expect(find.text(_session.user.email), findsNothing);
    expect(find.text('Adiantamento'), findsOneWidget);
    expect(find.text('1 pendência'), findsOneWidget);
    expect(find.textContaining('Violação de política'), findsNothing);
    expect(find.textContaining('20,00'), findsWidgets);
    expect(find.textContaining('10,00'), findsWidgets);
    expect((await h.store.loadReports()).single, report);
  });
  testWidgets('L4-10 valor inválido mantém dados e fila', (tester) async {
    final report = _report();
    final h = await _pump(tester, report, '/expenses/pc/items/new');
    await tester.enterText(find.widgetWithText(TextField, 'Valor'), '1,001');
    await tester.tap(find.text('Salvar gasto'));
    await tester.pumpAndSettle();
    expect(find.text('Valor inválido'), findsOneWidget);
    expect((await h.store.loadReports()).single, report);
    expect(await h.queue.load(), isEmpty);
  });
  testWidgets('L4-09 Salvar guarda prestação e ação mesmo sem internet', (
    tester,
  ) async {
    final h = await _pump(tester, _report(), '/expenses/new', offline: true);
    expect(find.text('Salva neste aparelho'), findsNothing);
    await tester.enterText(
      find.widgetWithText(TextField, 'Título da Prestação de Contas'),
      'Visita',
    );
    await tester.enterText(
      find.widgetWithText(TextField, 'Adiantamento'),
      '25',
    );
    await tester.enterText(
      find.widgetWithText(TextField, 'Centro de custo'),
      'Campo',
    );
    await tester.ensureVisible(find.widgetWithText(FilledButton, 'Salvar'));
    await tester.tap(find.widgetWithText(FilledButton, 'Salvar'));
    await tester.pumpAndSettle();
    final saved = (await h.store.loadReports()).singleWhere(
      (report) => report.title == 'Visita',
    );
    expect(saved.advance!.amount, 25);
    expect(
      h.router.routeInformationProvider.value.uri.path,
      '/expenses/${saved.localId}',
    );
    final actions = await h.queue.load();
    expect(actions, hasLength(1));
    expect(actions.single.type, ExpenseSyncActionTypes.reportCreate);
  });
  testWidgets('L4-05 selo longo e letra 1,5 cabem junto ao total', (
    tester,
  ) async {
    final report = _report().copyWith(
      status: ExpenseReportStatus.approvedFinance,
    );
    await _pump(tester, report, '/expenses/pc', scale: 1.5);
    expect(find.text('Aprovado pelo financeiro'), findsOneWidget);
    expect(find.text('Total'), findsOneWidget);
    expect(tester.takeException(), isNull);
    final selo = tester.getRect(find.text('Aprovado pelo financeiro'));
    expect(selo.left, greaterThanOrEqualTo(0));
    expect(selo.right, lessThanOrEqualTo(390));
  });
}
