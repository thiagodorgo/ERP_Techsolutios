// appvis1 — capturas da tela Início (tInicio) nos 3 temas, para a conferência
// visual do orquestrador (COMUM-APP-VISUAL-2412 item 3; D-DONO-2412 19:45).
// Não é golden: grava PNG fora do repositório, na pasta de `ERP_CAPTURAS_DIR`;
// sem a variável, o teste é pulado (o CI e a suíte não gravam nada).
// Nome: `inicio-<tema>-390.png`.
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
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
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'captura_helper.dart';
import '../support/mobile_access_test_support.dart';

const _tenant = 'tenant-appvis-inicio';
final _hoje = DateTime(2026, 12, 24);

BootstrapSession _session() => const BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Pátio Sul'),
  enabledModules: [
    EnabledModule(
      id: 'expense_management',
      title: 'Despesas',
      route: '/expenses',
      requiredPermissions: ['expense_report:create'],
    ),
  ],
  permissions: PermissionSet({'work_orders:read', 'expense_report:create'}),
  user: AuthenticatedUser(
    userId: 'operador-7',
    email: 'beatriz.lima@org-exemplo.app',
    tenantRole: 'operator',
    tenantRoles: ['operator'],
    scope: 'tenant',
  ),
);

WorkOrder _wo({
  required String id,
  required String code,
  required String customer,
  required String address,
  required WorkOrderStatus status,
  required DateTime scheduledAt,
  SyncStatus syncStatus = SyncStatus.synced,
}) => WorkOrder(
  localId: id,
  tenantId: _tenant,
  code: code,
  title: 'Guincho leve',
  customerName: customer,
  serviceAddress: address,
  status: status,
  priority: WorkOrderPriority.normal,
  syncStatus: syncStatus,
  createdAt: scheduledAt.subtract(const Duration(days: 1)),
  scheduledAt: scheduledAt,
  vehiclePlate: 'PTS-2C41',
  attendedVehiclePlateMasked: 'RIO2A**',
  attendedVehicleModel: 'Gol 1.6',
);

final _workOrders = <WorkOrder>[
  _wo(
    id: 'os-hj',
    code: 'OS-1042',
    customer: 'Mariana Costa',
    address: 'Av. das Palmeiras, 470 — Centro',
    status: WorkOrderStatus.scheduled,
    scheduledAt: _hoje.add(const Duration(hours: 16)),
  ),
  _wo(
    id: 'os-and',
    code: 'OS-1038',
    customer: 'Carlos Pereira',
    address: 'Rua do Comércio, 120 — Vila Nova',
    status: WorkOrderStatus.inService,
    scheduledAt: _hoje.add(const Duration(hours: 14)),
  ),
  _wo(
    id: 'os-env',
    code: 'OS-1039',
    customer: 'Júlia Andrade',
    address: 'Av. Brasil, 900 — Jardim',
    status: WorkOrderStatus.scheduled,
    scheduledAt: _hoje.add(const Duration(hours: 12)),
    syncStatus: SyncStatus.pending,
  ),
];

Widget _app(ThemeData theme, {double scale = 1}) {
  final router = GoRouter(
    initialLocation: '/',
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => HomeScreen(
          session: _session(),
          modoDev: false,
          clock: () => _hoje.add(const Duration(hours: 15)),
        ),
      ),
    ],
  );
  return ProviderScope(
    overrides: [
      towMobileScreenOverride,
      bootstrapSessionProvider.overrideWith((_) async => _session()),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore(_workOrders),
      ),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
    ],
    child: RepaintBoundary(
      key: capturaKey,
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        theme: theme,
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: TextScaler.linear(scale)),
          child: child!,
        ),
        themeAnimationDuration: Duration.zero,
        routerConfig: router,
      ),
    ),
  );
}

void main() {
  final skip = capturasDir == null
      ? 'sem ERP_CAPTURAS_DIR: captura só sob pedido, fora do repositório'
      : null;

  setUpAll(() async {
    if (skip != null) return;
    await loadRoboto();
    await loadMaterialIcons();
  });

  for (final tema in AppThemeMode.values) {
    for (final scale in [1.0, 1.5]) {
      testWidgets(
        'inicio-${tema.name}-390-${(scale * 100).round()}',
        skip: skip != null,
        (t) async {
          fixarTela(t, const Size(390, 812));
          await t.pumpWidget(_app(temaDe(tema), scale: scale));
          await t.pumpAndSettle();
          expect(find.text('Guincho leve'), findsWidgets);
          expect(t.takeException(), isNull);
          await capturar(
            t,
            'inicio-${tema.name}-390-${(scale * 100).round()}',
            pixelRatio: 1,
          );
        },
      );
    }
  }
}
