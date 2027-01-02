// A6 — Envios diz "Vistoria de chegada" e a placa, quando o aparelho a tem.
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/local_db/local_form_draft.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

SyncAction _vistoria(String processo, {String fase = 'entry'}) => SyncAction(
  clientActionId: 'acao-$processo',
  tenantId: devBootstrapSession.activeTenant.tenantId,
  userId: devBootstrapSession.user.userId,
  type: 'checklist.yard_run_create',
  payload: {
    'process_id': processo,
    'phase': fase,
    'local_run_id': 'run-$processo',
  },
  status: SyncStatus.pending,
  createdAt: DateTime.utc(2027, 1, 2, 12),
);

void main() {
  testWidgets('vistoria na fila aparece com nome e placa', (tester) async {
    tester.view.physicalSize = const Size(1080, 4200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final db = AppDatabase(NativeDatabase.memory());
    addTearDown(db.close);
    await tester.runAsync(
      () =>
          LocalFormDraft(
            db,
            devBootstrapSession,
            form: 'yard_operation',
            recordId: 'arrivals',
            fieldId: 'list',
          ).save({
            '|0':
                '{"items":[{"process_id":"p1","vehicle_plate":"ABC1D23"},'
                '{"process_id":"p2","vehicle_plate":null}],"more":false}',
          }),
    );
    final router = GoRouter(
      initialLocation: '/sync',
      routes: [GoRoute(path: '/sync', builder: (_, _) => const SyncScreen())],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          appDatabaseProvider.overrideWithValue(db),
          syncActionStoreProvider.overrideWithValue(
            InMemorySyncActionStore([
              _vistoria('p1'),
              _vistoria('p2'),
              _vistoria('p3', fase: 'exit'),
            ]),
          ),
          currentSyncUserIdProvider.overrideWithValue(
            devBootstrapSession.user.userId,
          ),
          expenseLocalStoreProvider.overrideWithValue(
            InMemoryExpenseLocalStore(),
          ),
          workOrderLocalStoreProvider.overrideWithValue(
            InMemoryWorkOrderLocalStore(),
          ),
          bootstrapSessionProvider.overrideWith(
            (_) async => devBootstrapSession,
          ),
        ],
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    for (var i = 0; i < 10; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 20)),
      );
      await tester.pump();
    }
    expect(find.text('Vistoria de chegada · ABC1D23'), findsOneWidget);
    expect(find.text('Vistoria de chegada'), findsOneWidget);
    expect(find.text('Vistoria de saída'), findsOneWidget);
    expect(find.text('Ação de Checklists'), findsNothing);
  });
}
