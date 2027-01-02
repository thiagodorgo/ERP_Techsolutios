// A2 — a hora que vem do servidor em UTC aparece no horário do aparelho.
// Num aparelho em UTC os dois valores são iguais e o teste não distingue.
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_upload.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/data/repair_photos_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../support/mobile_access_test_support.dart';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: 't1', displayName: 'Pátio Sul'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read', 'work_orders:status'}),
  user: AuthenticatedUser(
    userId: 'u1',
    email: 'ana.exemplo@teste.local',
    name: 'Ana Exemplo',
    tenantRole: 'operator',
    tenantRoles: ['operator'],
    scope: 'tenant',
  ),
);

void main() {
  testWidgets('Início mostra a OS das 22:30 como de hoje e às 22:30', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1170, 4200);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final agora = DateTime(2026, 12, 25, 10);
    final router = GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (_, _) =>
              HomeScreen(session: _session, modoDev: false, clock: () => agora),
        ),
      ],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          towMobileScreenOverride,
          bootstrapSessionProvider.overrideWith((_) async => _session),
          workOrderLocalStoreProvider.overrideWithValue(
            InMemoryWorkOrderLocalStore([
              WorkOrder(
                localId: '1',
                tenantId: 't1',
                code: 'OS-1',
                title: 'Remoção de veículo',
                customerName: 'Cliente de exemplo',
                serviceAddress: 'Rua Exemplo, 1200',
                status: WorkOrderStatus.scheduled,
                priority: WorkOrderPriority.normal,
                syncStatus: SyncStatus.synced,
                createdAt: agora.toUtc(),
                scheduledAt: DateTime(2026, 12, 25, 22, 30).toUtc(),
              ),
            ]),
          ),
          checklistLocalStoreProvider.overrideWithValue(
            InMemoryChecklistLocalStore(),
          ),
          currentSyncUserIdProvider.overrideWithValue('u1'),
          yardEntryPhotoStoreProvider.overrideWithValue(
            InMemoryYardEntryPhotoStore(),
          ),
          expenseLocalStoreProvider.overrideWithValue(
            InMemoryExpenseLocalStore(),
          ),
          repairPhotoStoreProvider.overrideWithValue(
            InMemoryRepairPhotoStore(),
          ),
          syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore()),
        ],
        child: MaterialApp.router(
          theme: ErpMobileTheme.light(),
          routerConfig: router,
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Próxima, às 22:30'), findsOneWidget);
    expect(find.text('1'), findsWidgets);
  });
}
